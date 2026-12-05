import fs from 'node:fs'
import path from 'node:path'

/**
 * 浏览历史（对标 Edge 的「历史记录」）。
 *
 * 数据来源：主进程给每个 guest webContents 挂 did-navigate / did-navigate-in-page /
 * page-title-updated，导航落地就记一条。
 *
 * 2026-11-05 起按容器隔离：记录里带 containerId，界面只列当前容器的历史；
 * 底层仍存同一个 history.json（省得每个容器一份文件）。下载记录不受影响，仍是全局共享。
 *
 * 同 URL 合并：一个页面反复访问只占一条，visits 累加、visitedAt 取最近一次 ——
 * 与 Edge 历史列表的表现一致（不会一天刷出几十条同一个页面）。
 */

const uid = () => 'h_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4)

function normalize(raw, limit) {
  const d = raw && typeof raw === 'object' ? raw : {}
  const items = Array.isArray(d.items) ? d.items.filter((i) => i && i.url) : []
  return items.slice(0, limit).map((i) => ({
    id: String(i.id || uid()),
    url: String(i.url),
    title: String(i.title || i.url),
    host: String(i.host || ''),
    containerId: i.containerId || null,
    containerName: String(i.containerName || ''),
    visits: Number(i.visits) || 1,
    visitedAt: Number(i.visitedAt) || Date.now(),
  }))
}

export class History {
  constructor({ dir, limit = 5000, log = console.log } = {}) {
    this.file = path.join(dir, 'history.json')
    this.limit = limit
    this.log = log
    try {
      this.items = normalize(JSON.parse(fs.readFileSync(this.file, 'utf8')), limit)
    } catch { this.items = [] }
    this.saveTimer = null
  }

  save(now = false) {
    if (now) {
      clearTimeout(this.saveTimer); this.saveTimer = null
      try {
        // 历史可能上万条，落盘前不美化，省空间也快
        fs.writeFileSync(this.file, JSON.stringify({ version: 1, items: this.items }))
      } catch (e) { this.log('[history] save', e?.message) }
      return
    }
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.save(true) }, 800)
  }

  add({ url, title, containerId, containerName, tabId } = {}) {
    const u = String(url || '')
    if (!/^https?:/i.test(u)) return null
    let host = ''
    try { host = new URL(u).host } catch {}
    const t = String(title || '').trim()
    const now = Date.now()
    const exist = this.items.find((i) => i.url === u)
    if (exist) {
      // 30 秒内的连续上报（标题晚到、SPA 内跳转）只更新时间与标题，不算新一次访问
      const recent = now - exist.visitedAt < 30000
      exist.visits = recent ? exist.visits : exist.visits + 1
      exist.visitedAt = now
      if (t) exist.title = t
      if (containerName) exist.containerName = String(containerName)
      if (containerId) exist.containerId = containerId
      exist.host = exist.host || host
      // 挪到最前，保持「最近访问在最上」
      const i = this.items.indexOf(exist)
      if (i > 0) { this.items.splice(i, 1); this.items.unshift(exist) }
      this.save()
      return exist
    }
    const rec = {
      id: uid(),
      url: u,
      title: t || u,
      host,
      containerId: containerId || null,
      containerName: containerName ? String(containerName) : '',
      visits: 1,
      visitedAt: now,
      tabId: tabId || null,
    }
    this.items.unshift(rec)
    if (this.items.length > this.limit) this.items.length = this.limit
    this.save()
    return rec
  }

  list({ q = '', limit = 500, containerId = null } = {}) {
    const s = String(q || '').trim().toLowerCase()
    // 2026-11-05 起按容器隔离：只看自己容器的历史（A 账号看过什么不该出现在 B 账号列表里）
    let out = containerId ? this.items.filter((i) => i.containerId === String(containerId)) : this.items
    if (s) {
      out = out.filter((i) => i.title.toLowerCase().includes(s)
        || i.url.toLowerCase().includes(s)
        || (i.host || '').toLowerCase().includes(s)
        || (i.containerName || '').toLowerCase().includes(s))
    }
    return out.slice(0, limit)
  }

  remove(id) {
    const n = this.items.length
    this.items = this.items.filter((i) => i.id !== id)
    this.save()
    return this.items.length !== n
  }

  /** 旧数据（无 containerId）一次性归给某个容器 */
  assignOwner(containerId) {
    const id = containerId ? String(containerId) : null
    if (!id) return false
    let n = 0
    for (const i of this.items) if (!i.containerId) { i.containerId = id; n++ }
    if (n) { this.save(true); this.log('[history] 已把 ' + n + ' 条旧历史归给容器 ' + id) }
    return n > 0
  }

  /** range: 'hour' | 'today' | 'all'；containerId 给了就只清这个容器的历史 */
  clear(range = 'all', containerId = null) {
    const now = Date.now()
    const cid = containerId ? String(containerId) : null
    let keep
    if (range === 'hour') keep = (i) => now - i.visitedAt > 3600e3
    else if (range === 'today') {
      const d = new Date(); d.setHours(0, 0, 0, 0)
      const t0 = d.getTime()
      keep = (i) => i.visitedAt < t0
    } else keep = () => false
    const before = this.items.length
    this.items = this.items.filter((i) => (cid && i.containerId !== cid) ? true : keep(i))
    this.save(true)
    return { removed: before - this.items.length, left: this.items.length }
  }

  stats(containerId = null) {
    const today = new Date(); today.setHours(0, 0, 0, 0)
    const cid = containerId ? String(containerId) : null
    const pool = cid ? this.items.filter((i) => i.containerId === cid) : this.items
    return {
      total: pool.length,
      today: pool.filter((i) => i.visitedAt >= today.getTime()).length,
    }
  }
}
