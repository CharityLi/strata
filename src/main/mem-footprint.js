/**
 * 应用内存采集（macOS 使用真实 phys_footprint，避免压缩内存导致上限失灵）。
 *
 * 背景（2026-11-27）：
 *   Electron 的 app.getAppMetrics().memory.workingSetSize 在 macOS 上只反映未压缩的常驻内存（RSS）。
 *   当 16GB 机器内存紧张时，macOS 会把 Strata 5GB+ 的页面压进压缩内存（CMPRS），导致 workingSetSize
 *   掉到 ~1.2GB，远低于 memCeilingGB=3GB，回收器误以为内存充裕而完全不触发，最终 MangoDisk/活动监视器
 *   里显示 7.3GB 占用。
 *
 *   这里在 macOS 上异步采样一次 `top -l 1 -stats pid,mem,cmprs -o mem`（带 10s 缓存与并发去重），
 *   用真实的 MEM（phys_footprint = 物理脏页 + 压缩内存 + GPU 纹理）作为主统计口径；
 *   非 macOS 或采样失败时平滑回退到 Electron workingSetSize。
 */
import { execFile } from 'node:child_process'

const CACHE_TTL_MS = 10_000
let cacheAt = 0
let cacheMap = null
let inflight = null

/** 解析 macOS top 的内存字段（如 "2499M", "8369K", "1.2G", "0B", "120M+"）为 MB 整数 */
export function parseTopMemMb (raw) {
  const s = String(raw || '').trim().replace(/[+-]$/, '')
  const m = /^(\d+(?:\.\d+)?)([BKMGT]?)$/i.exec(s)
  if (!m) return 0
  const val = Number(m[1])
  if (!Number.isFinite(val)) return 0
  const unit = (m[2] || 'B').toUpperCase()
  if (unit === 'G') return Math.round(val * 1024)
  if (unit === 'T') return Math.round(val * 1024 * 1024)
  if (unit === 'M') return Math.round(val)
  if (unit === 'K') return Math.round(val / 1024)
  return Math.round(val / (1024 * 1024))
}

/** 解析 `top -l 1 -stats pid,mem,cmprs` 输出为 Map<pid, { footprintMb, compressedMb }> */
export function parseTopOutput (stdout) {
  const map = new Map()
  if (!stdout) return map
  const lines = String(stdout).split('\n')
  let inTable = false
  for (const line of lines) {
    if (!inTable) {
      if (/^\s*PID\s+MEM\s+CMPRS/i.test(line)) inTable = true
      continue
    }
    const parts = line.trim().split(/\s+/)
    if (parts.length < 3) continue
    const pid = Number(parts[0])
    if (!Number.isInteger(pid) || pid <= 0) continue
    map.set(pid, {
      footprintMb: parseTopMemMb(parts[1]),
      compressedMb: parseTopMemMb(parts[2]),
    })
  }
  return map
}

export function sampleMacFootprints ({ force = false } = {}) {
  if (process.platform !== 'darwin') return Promise.resolve(null)
  const now = Date.now()
  if (!force && cacheMap && now - cacheAt < CACHE_TTL_MS) {
    return Promise.resolve(cacheMap)
  }
  if (inflight) return inflight
  inflight = new Promise((resolve) => {
    execFile(
      'top',
      ['-l', '1', '-stats', 'pid,mem,cmprs', '-o', 'mem'],
      { timeout: 4000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        inflight = null
        if (err || !stdout) {
          resolve(cacheMap || null)
          return
        }
        const parsed = parseTopOutput(stdout)
        if (parsed.size > 0) {
          cacheMap = parsed
          cacheAt = Date.now()
          resolve(parsed)
        } else {
          resolve(cacheMap || null)
        }
      },
    )
  })
  return inflight
}

/**
 * 采集当前应用所有进程的内存与视图映射。
 * 返回结构向后兼容旧版 fxk:mem:stats，并补充 rssMb / compressedMb / pidToMb。
 */
export async function getAppMemoryStats ({ app, viewHost, force = false } = {}) {
  try {
    const rawMetrics = app.getAppMetrics() || []
    const fpMap = await sampleMacFootprints({ force })

    const metrics = rawMetrics.map((m) => {
      const rssMb = Math.round((m.memory?.workingSetSize || 0) / 1024)
      const privateMb = m.memory?.privateBytes ? Math.round(m.memory.privateBytes / 1024) : 0
      const fp = fpMap?.get(m.pid) || null
      const footprintMb = fp ? fp.footprintMb : rssMb
      const compressedMb = fp ? fp.compressedMb : 0
      const mb = Math.max(footprintMb, rssMb)
      return {
        pid: m.pid,
        type: m.type,
        name: m.name || '',
        cpu: Math.round((m.cpu?.percentCPUUsage || 0) * 10) / 10,
        mb,
        rssMb,
        compressedMb,
        privateMb,
      }
    }).sort((a, b) => b.mb - a.mb)

    const views = []
    const seenWc = new Set()
    for (const entry of (viewHost?.list?.() || [])) {
      const wc = entry && entry.wc
      if (!wc || wc.isDestroyed() || seenWc.has(wc.id)) continue
      let url = ''
      try { url = wc.getURL() || '' } catch {}
      let pid = 0
      try { pid = wc.getOSProcessId ? wc.getOSProcessId() : wc.getProcessId() } catch {}
      seenWc.add(wc.id)
      views.push({ tabId: entry.tabId, wcId: wc.id, pid, url: url.slice(0, 140) })
    }
    const byPid = new Map(views.map((v) => [v.pid, v]))
    const pidToMb = new Map(metrics.map((m) => [m.pid, m.mb]))
    const totalMb = metrics.reduce((s, m) => s + m.mb, 0)
    const rssMb = metrics.reduce((s, m) => s + m.rssMb, 0)
    const compressedMb = metrics.reduce((s, m) => s + m.compressedMb, 0)
    const privateMb = metrics.reduce((s, m) => s + (m.privateMb || 0), 0)

    let system = null
    try {
      const si = process.getSystemMemoryInfo()
      system = {
        totalMb: Math.round((si.total || 0) / 1024),
        freeMb: Math.round((si.free || 0) / 1024),
        swapTotalMb: Math.round((si.swapTotal || 0) / 1024),
        swapFreeMb: Math.round((si.swapFree || 0) / 1024),
      }
    } catch {}

    return {
      ok: true,
      totalMb,
      rssMb,
      compressedMb,
      privateMb,
      system,
      metrics: metrics.map((m) => ({ ...m, url: byPid.get(m.pid)?.url || '' })),
      views: views.length,
      pidToMb,
    }
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) }
  }
}
