'use strict'
/**
 * 多线程 HTTP/HTTPS 下载引擎（自研，替代 aria2 的 HTTP 部分）
 *
 * 为什么不用 aria2：aria2 官方 release 不提供 macOS 二进制，conda-forge 的
 * aarch64 包依赖一长串 conda 私有 dylib（libxml2.16 / libcrypto.4 / libcares.2 …），
 * 在没装 Homebrew 的机器上根本拼不起来。自己实现分片并发，零依赖、可随包分发。
 *
 * 能力：Range 分片并发、重定向跟随、Content-Disposition 文件名、进度与速度回调、
 *      取消/超时、失败分片重试。BT/磁力不在范围内（需要 aria2/qBittorrent）。
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { URL } from 'node:url'

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'

const REDIRECT = new Set([301, 302, 303, 307, 308])

function agentOf(u) {
  return u.protocol === 'https:' ? https : http
}

/** 发一个请求，自动跟随重定向（最多 6 跳）。回调拿到最终 response。 */
function request(url, opts = {}, hops = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const mod = agentOf(u)
    const req = mod.request(u, {
      method: opts.method || 'GET',
      headers: {
        'user-agent': DEFAULT_UA,
        'accept': '*/*',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...(opts.headers || {}),
      },
      timeout: opts.timeout || 30000,
      // Electron 内置 Node 不一定做 v6→v4 的 happy-eyeballs 回退，显式打开：
      // v6 路径黑洞时 300ms 就切 v4，不至于卡到 12s 的 ETIMEDOUT
      ...(opts.family ? { family: opts.family } : { autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 300 }),
    }, (res) => {
      const code = res.statusCode || 0
      if (REDIRECT.has(code) && res.headers.location && hops < 6) {
        res.resume()
        const next = new URL(res.headers.location, url).toString()
        resolve(request(next, opts, hops + 1))
        return
      }
      resolve(res)
    })
    req.on('timeout', () => req.destroy(new Error('请求超时')))
    req.on('error', reject)
    if (opts.signal) {
      if (opts.signal.aborted) { req.destroy(new Error('已取消')); return }
      opts.signal.addEventListener('abort', () => req.destroy(new Error('已取消')), { once: true })
    }
    req.end()
  })
}

/** 从 Content-Disposition 里抠文件名（支持 RFC 5987 的 filename*） */
function nameFromDisposition(cd) {
  if (!cd) return ''
  const star = /filename\*=\s*([^;]+)/i.exec(cd)
  if (star) {
    const v = star[1].trim().replace(/^["']|["']$/g, '')
    const m = /^([^']*)'[^']*'(.*)$/.exec(v)
    try { return decodeURIComponent(m ? m[2] : v) } catch { return m ? m[2] : v }
  }
  const plain = /filename=\s*("([^"]*)"|[^;]+)/i.exec(cd)
  if (plain) {
    const v = (plain[2] != null ? plain[2] : plain[1]).trim().replace(/^["']|["']$/g, '')
    try { return decodeURIComponent(v) } catch { return v }
  }
  return ''
}

function nameFromUrl(url) {
  try {
    const u = new URL(url)
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '')
    return last || ''
  } catch { return '' }
}

/**
 * 探测远端：大小、是否支持 Range、建议文件名。
 * 先 HEAD；HEAD 被拒或没有 content-length 时退化为「GET + Range: bytes=0-0」。
 */
async function probe(url, headers = {}, signal) {
  let res
  try {
    res = await request(url, { method: 'HEAD', headers, signal })
    if (res.statusCode && res.statusCode >= 400) throw new Error('HEAD ' + res.statusCode)
  } catch {
    res = await request(url, { method: 'GET', headers: { ...headers, range: 'bytes=0-0' }, signal })
  }
  const h = res.headers || {}
  let total = Number(h['content-length'] || 0)
  let ranges = /bytes/i.test(h['accept-ranges'] || '')
  if (res.statusCode === 206) {
    const cr = /bytes\s+0-0\/(\d+)/i.exec(h['content-range'] || '')
    if (cr) total = Number(cr[1])
    ranges = true
  }
  // HEAD 不返回 content-length 的站点（部分 CDN）再补一次探测
  if (!total) {
    try {
      const r2 = await request(url, { method: 'GET', headers: { ...headers, range: 'bytes=0-0' }, signal })
      const cr = /bytes\s+0-0\/(\d+)/i.exec((r2.headers || {})['content-range'] || '')
      if (cr) { total = Number(cr[1]); ranges = true }
      r2.resume()
    } catch { /* 拿不到就按未知大小处理 */ }
  }
  res.resume()
  const filename = nameFromDisposition(h['content-disposition']) || nameFromUrl(url) || 'download'
  return {
    total: Number.isFinite(total) && total > 0 ? total : 0,
    ranges,
    filename,
    type: h['content-type'] || '',
  }
}

/** 单分片下载：把 [start,end] 写到 fd 的对应偏移 */
async function fetchRange(url, start, end, fd, headers, signal, onBytes) {
  const res = await request(url, { headers: { ...headers, range: 'bytes=' + start + '-' + end }, signal })
  if (!res.statusCode || (res.statusCode !== 206 && res.statusCode !== 200)) {
    res.resume()
    throw new Error('HTTP ' + res.statusCode)
  }
  // 不支持 Range 的服务器会回 200 整个文件，此时只能顺序写
  if (res.statusCode === 200 && start > 0) {
    res.resume()
    throw new Error('服务器不支持分段')
  }
  res.on('data', (buf) => onBytes(buf.length))
  await pipeline(res, fs.createWriteStream('', { fd, start, autoClose: false, flags: 'r+' }))
  return true
}

/**
 * 下载单个文件。
 * @returns {Promise<{savePath:string, bytes:number, filename:string}>}
 */
async function downloadFile(opts) {
  const {
    url, dest, headers = {}, concurrency = 6, chunkMin = 1 << 20,
    onProgress = () => {}, onMeta = () => {}, signal,
  } = opts
  const info = await probe(url, headers, signal)
  onMeta(info)

  const part = dest + '.part'
  const total = info.total
  const useRanges = info.ranges && total > 0 && total > chunkMin

  let received = 0
  let speedWindow = []
  const tick = () => {
    const now = Date.now()
    speedWindow.push([now, received])
    while (speedWindow.length > 2 && now - speedWindow[0][0] > 3000) speedWindow.shift()
    const first = speedWindow[0]
    const speed = first && now > first[0] ? Math.round(((received - first[1]) * 1000) / (now - first[0])) : 0
    onProgress({ received, total, speed })
  }
  const timer = setInterval(tick, 400)
  tick()

  try {
    if (useRanges) {
      const fh = await fsp.open(part, 'w')
      await fh.truncate(total)
      const fd = fh.fd
      // 分片数：至少 2，最多 concurrency*3，每片不小于 1MB
      const n = Math.max(2, Math.min(concurrency * 3, Math.ceil(total / chunkMin)))
      const size = Math.ceil(total / n)
      const jobs = []
      for (let i = 0; i < n; i++) {
        const start = i * size
        const end = Math.min(total - 1, start + size - 1)
        if (start > end) continue
        jobs.push((async () => {
          let tries = 0
          for (;;) {
            try {
              await fetchRange(url, start, end, fd, headers, signal, (n2) => { received += n2 })
              return
            } catch (e) {
              if (signal && signal.aborted) throw e
              if (++tries >= 3) throw e
              await new Promise((r) => setTimeout(r, 400 * tries))
            }
          }
        })())
      }
      await Promise.all(jobs)
      await fh.close()
    } else {
      const res = await request(url, { headers, signal })
      if (!res.statusCode || res.statusCode >= 400) { res.resume(); throw new Error('HTTP ' + res.statusCode) }
      res.on('data', (b) => { received += b.length })
      await pipeline(res, fs.createWriteStream(part))
    }
    clearInterval(timer)
    tick()
    await fsp.rename(part, dest)
    return { savePath: dest, bytes: received, filename: path.basename(dest) }
  } catch (e) {
    clearInterval(timer)
    try { await fsp.unlink(part) } catch {}
    throw e
  }
}

export { downloadFile, probe, nameFromDisposition, nameFromUrl, DEFAULT_UA }