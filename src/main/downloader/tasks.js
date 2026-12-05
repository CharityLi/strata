'use strict'
/**
 * 下载任务调度：把「粘贴链接下载 / 网页里抓到的直链」交给自研 http 引擎或 yt-dlp。
 *
 * 为什么单独一层：
 *  - Electron 的 will-download 只能接管「页面自己发起的下载」，用户在地址栏粘一个直链、
 *    或者我们要把网盘解析出来的直链丢进去，都没有 DownloadItem 可接。
 *  - 这里维护自己的任务列表，字段与 will-download 那条记录对齐（publicDownload 能直接发），
 *    只是多 engine / speed / via 三个字段。
 *
 * 并发：同时最多 MAX_ACTIVE 个任务在跑，其余排队。分片本身已经是 6 并发，
 * 再叠太多任务只会互相抢带宽（实测 6 任务时单任务速度掉到 1/4）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { downloadFile, probe, nameFromDisposition } from './http-engine.js'
import { runYtDlp, looksLikeMedia, ensureYtDlp } from './ytdlp.js'

const MAX_ACTIVE = 3

export function createTaskRunner(opts) {
  const {
    getDownloads,         // () => index.js 的模块级数组：那边 clear/remove 会整体替换数组，必须每次现取
    pushDownloads,
    maxDownloads = 30,
    getDownloadsDir,     // () => 下载目录（延迟取，app.getPath 在 ready 前不稳）
    uniqueSavePath,       // (dir, filename) => 不重名的绝对路径
    log = () => {},
    getConcurrency = () => 6,
  } = opts

  let seq = 0
  const sigs = new Map()   // id -> AbortController
  const queue = []
  let active = 0

  const list = () => getDownloads() || []

  function trim() {
    // 只裁掉最老的「已结束」记录，正在跑的一条都不能丢
    const arr = list()
    if (arr.length <= maxDownloads) return
    for (let i = arr.length - 1; i >= 0 && arr.length > maxDownloads; i--) {
      const d = arr[i]
      if (d.state === 'progressing' || d.state === 'paused') continue
      arr.splice(i, 1)
    }
  }

  function hostOf(url) {
    try { return new URL(url).host } catch { return '' }
  }

  function pickName(url, filename, info) {
    const fromHeader = info?.filename && info.filename !== 'download' ? info.filename : ''
    const raw = filename || fromHeader || (() => {
      try {
        const u = new URL(url)
        const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '')
        if (last && /\.[a-z0-9]{1,6}$/i.test(last)) return last
      } catch {}
      return ''
    })() || 'download'
    // 去掉 Windows/Unix 都不认的字符，别让文件名把保存路径带歪
    return raw.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 180)
  }

  function nextTick() {
    while (active < MAX_ACTIVE && queue.length) {
      const job = queue.shift()
      active++
      job().finally(() => { active--; nextTick() })
    }
  }

  /** 新建一个下载任务。返回 rec（已 unshift 进 downloads）。 */
  function add({ url, filename, headers, containerId, via = 'manual', engine } = {}) {
    if (!url || !/^https?:\/\//i.test(url)) return { ok: false, error: '只支持 http / https 直链' }
    const id = 'n_' + ++seq
    const useYt = engine === 'ytdlp' || (engine !== 'http' && looksLikeMedia(url))
    const rec = {
      id,
      filename: filename || '',
      url,
      host: hostOf(url),
      state: 'progressing',
      paused: false,
      received: 0,
      total: 0,
      savePath: '',
      startedAt: Date.now(),
      doneAt: 0,
      fromUrl: '',
      note: '',
      engine: useYt ? 'ytdlp' : 'http',
      speed: 0,
      via,
      containerId: containerId || null,
    }
    list().unshift(rec)
    trim()
    pushDownloads()
    log('[dl] add', rec.engine, url, 'via', via)
    queue.push(() => run(rec, { headers }))
    nextTick()
    return { ok: true, id }
  }

  async function run(rec, { headers = {} } = {}) {
    const ac = new AbortController()
    sigs.set(rec.id, ac)
    try {
      if (rec.engine === 'ytdlp') {
        rec.note = '正在准备 yt-dlp…'
        pushDownloads()
        await ensureYtDlp({ log })
        rec.note = ''
        const r = await runYtDlp({
          url: rec.url,
          dir: getDownloadsDir(),
          signal: ac.signal,
          onProgress: (p) => {
            if (p.received) rec.received = p.received
            if (p.total) rec.total = p.total
            if (p.speed) rec.speed = p.speed
            if (p.file && !rec.filename) rec.filename = path.basename(p.file)
            pushDownloads()
          },
          onFile: (f) => { rec.savePath = f; if (!rec.filename) rec.filename = path.basename(f); pushDownloads() },
          log,
        })
        rec.received = r.bytes || rec.received
        rec.total = r.bytes || rec.total
        if (!rec.savePath && r.file) rec.savePath = r.file
        rec.state = 'completed'
      } else {
        let info = null
        try { info = await probe(rec.url, headers, ac.signal) } catch (e) { log('[dl] probe failed', e?.message) }
        if (info) {
          rec.total = info.total || rec.total
          if (!rec.filename) rec.filename = nameFromDisposition('') || ''
        }
        const name = pickName(rec.url, rec.filename, info)
        rec.filename = name
        const dest = uniqueSavePath(getDownloadsDir(), name)
        rec.savePath = dest
        rec.note = info && !info.ranges ? '服务器不支持分段，单线程下载' : ''
        pushDownloads()
        const r = await downloadFile({
          url: rec.url,
          dest,
          headers,
          concurrency: getConcurrency(),
          signal: ac.signal,
          onProgress: (p) => {
            rec.received = p.received
            if (p.total) rec.total = p.total
            rec.speed = p.speed || 0
            pushDownloads()
          },
        })
        rec.received = r.bytes
        rec.total = r.bytes
        rec.state = 'completed'
      }
      rec.speed = 0
      rec.doneAt = Date.now()
      log('[dl] done', rec.id, rec.filename, rec.received)
    } catch (e) {
      rec.speed = 0
      rec.doneAt = Date.now()
      const msg = String(e?.message || e)
      rec.state = /取消|abort/i.test(msg) ? 'cancelled' : 'interrupted'
      rec.note = rec.state === 'cancelled' ? '已取消' : msg.slice(0, 120)
      log('[dl] fail', rec.id, msg)
      // 半截文件留着没用，且 .part 也不会再被续传（还没做断点续传）
      try { if (rec.savePath && fs.existsSync(rec.savePath + '.part')) fs.unlinkSync(rec.savePath + '.part') } catch {}
    } finally {
      sigs.delete(rec.id)
      trim()
      pushDownloads(true)
    }
  }

  function cancel(id) {
    const ac = sigs.get(id)
    const rec = list().find((d) => d.id === id)
    if (ac) {
      ac.abort()
      return { ok: true }
    }
    // 还没轮到跑（在队列里）：直接标取消，等它被调度时立刻失败退出
    if (rec && rec.state === 'progressing') {
      rec.state = 'cancelled'
      rec.doneAt = Date.now()
      rec.note = '已取消'
      pushDownloads()
      return { ok: true }
    }
    return { ok: false, error: '任务不存在或已结束' }
  }

  function activeCount() { return active }

  /**
   * 等一个任务真正结束（completed / cancelled / interrupted）再回话。
   *
   * 为什么必须有：用户脚本的 GM_download 语义是「下载完成的回调」。此前 fxk:us:download
   * 在 add() 入队那一刻就 resolve，脚本（LinkSwift）立刻认为成功并弹「下载完成」，
   * 于是网盘页不跳直链、磁盘上也没有文件——看起来像「接了管却没下」。
   * timeoutMs <= 0 表示不限时（大文件要跑很久）。
   */
  function waitForTerminal(id, { timeoutMs = 0, intervalMs = 400 } = {}) {
    return new Promise((resolve) => {
      const started = Date.now()
      const tick = () => {
        const rec = list().find((d) => d.id === id)
        if (!rec) return resolve({ ok: false, state: 'missing', error: '任务已被清理' })
        if (rec.state !== 'progressing' && rec.state !== 'paused') {
          const ok = rec.state === 'completed'
          return resolve({
            ok,
            state: rec.state,
            savePath: rec.savePath || '',
            filename: rec.filename || '',
            received: rec.received || 0,
            error: ok ? '' : (rec.note || '下载失败'),
          })
        }
        if (timeoutMs > 0 && Date.now() - started > timeoutMs) {
          return resolve({ ok: false, state: 'timeout', error: '等待下载结束超时' })
        }
        setTimeout(tick, intervalMs)
      }
      setTimeout(tick, intervalMs)
    })
  }

  return { add, cancel, activeCount, waitForTerminal }
}