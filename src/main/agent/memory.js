import fs from 'node:fs'
import path from 'node:path'

/**
 * 元素记忆：第一次靠全页扫描找到元素，把它的稳定选择器记下来；
 * 下次同一页面、同一语义目标直接命中选择器，跳过扫描。
 */
export class ElementMemory {
  constructor(file) {
    this.file = file
    this.data = { pages: {} }
    try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
    if (!this.data.pages) this.data.pages = {}
  }

  static pageKey(url) {
    if (!url) return 'unknown'
    try {
      const u = new URL(url)
      // 纷享销客是 hash 路由，用 path + hash 作为页面指纹
      return u.host + u.pathname + (u.hash || '')
    } catch { return String(url) }
  }

  get(pageKey, target) {
    const p = this.data.pages[pageKey]
    return p ? p[target] : null
  }

  put(pageKey, target, selector) {
    if (!this.data.pages[pageKey]) this.data.pages[pageKey] = {}
    const prev = this.data.pages[pageKey][target]
    this.data.pages[pageKey][target] = {
      selector,
      hits: (prev?.hits || 0) + 1,
      lastUsed: Date.now(),
    }
    this.save()
  }

  bump(pageKey, target) {
    const cur = this.get(pageKey, target)
    if (!cur) return
    cur.hits += 1
    cur.lastUsed = Date.now()
    this.save()
  }

  drop(pageKey, target) {
    const p = this.data.pages[pageKey]
    if (p && p[target]) { delete p[target]; this.save() }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2))
    } catch (e) { console.error('[memory] save failed', e) }
  }

  stats() {
    const pages = Object.entries(this.data.pages).map(([k, v]) => ({
      page: k,
      targets: Object.entries(v).map(([t, m]) => ({ target: t, hits: m.hits, selector: m.selector })),
    }))
    return pages
  }
}
