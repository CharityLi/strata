/**
 * 容器「Agent 接管中」活动标记。
 * 从 ContainerManager 原型上拆出来（Object.assign 注入），通过 this.agentActive / this.win 访问实例状态。
 * 语义：Agent 每做一次操作就点亮（AGENT_ACTIVE_TTL 内无新操作自动熄灭）；手动点亮（pinned）期间不自动熄灭。
 *
 * 2026-11-11 鱼仔：两个 Agent 同时操作同一个容器的两个页签时，动效会「争来争去」——
 * 旧实现每个容器只存一条记录，后一个 Agent 的动作把前一个的 tabId 顶掉，前一个页签的动效就灭了。
 * 现在按 Agent 分开记（agents: Map<actor, rec>）：各自计时、各自熄灭，对外聚合出 tabs 数组，
 * 渲染层把所有在操作的页签一起点亮，互不覆盖。
 */
import { createRequire } from 'node:module'
import { AGENT_ACTIVE_TTL } from './settings-defaults.js'

const actorKey = (a) => String(a || 'agent').slice(0, 40)

/**
 * 惰性取 Electron 的 BrowserWindow：agent-activity 也被纯 Node 单测直接 import，
 * 不能在模块顶层 `import { BrowserWindow } from 'electron'`（非 Electron 进程里会解析失败）。
 */
let cachedBrowserWindow = null
function browserWindowClass() {
  if (cachedBrowserWindow !== null) return cachedBrowserWindow
  try {
    const req = createRequire(import.meta.url)
    const mod = req('electron')
    cachedBrowserWindow = mod && typeof mod === 'object' ? (mod.BrowserWindow || null) : null
  } catch {
    cachedBrowserWindow = null
  }
  return cachedBrowserWindow
}

export const agentActivity = {
  markAgentActive(containerId, tabId = null, op = 'operate', actor = 'agent', detail = '') {
    if (!containerId) return
    const key = actorKey(actor)
    let node = this.agentActive.get(containerId)
    if (!node || !(node.agents instanceof Map)) {
      node = { agents: new Map(), since: Date.now() }
      this.agentActive.set(containerId, node)
    }
    const prev = node.agents.get(key)
    if (prev?.pinned) { // 手动点亮（预览/调试）期间不被自动熄灭，只续一下时间
      prev.at = Date.now()
      if (detail) prev.detail = String(detail).slice(0, 48)
      this._emitAgent(containerId)
      return
    }
    const now = Date.now()
    const rec = {
      active: true,
      actor: key,
      tabId: tabId || prev?.tabId || null,
      op,
      detail: String(detail || '').slice(0, 48),
      since: prev?.since || now,
      at: now,
      ops: (prev?.ops || 0) + 1,
    }
    clearTimeout(prev?._timer)
    node.agents.set(key, rec)
    rec._timer = setTimeout(() => {
      const cur = node.agents.get(key)
      if (cur && cur.at === rec.at) {
        node.agents.delete(key)
        // 最后一个 Agent 也停了 → 整条记录删掉，别留空壳（否则「Agent 在操作」的判断永远是 true）
        if (!node.agents.size && this.agentActive.get(containerId) === node) this.agentActive.delete(containerId)
        try { this.onAgentActivityCleared?.({ containerId, tabId: cur.tabId || null, actor: key }) } catch {}
        this._emitAgent(containerId)
      }
    }, AGENT_ACTIVE_TTL)
    try { rec._timer.unref?.() } catch {}
    this._emitAgent(containerId)
  },

  /** 手动点亮 / 熄灭（预览样式、调试接口用）；点亮期间常驻，不自动熄灭 */
  setAgentActive(containerId, on, op = 'preview', actor = 'preview') {
    if (!containerId) return null
    if (on) {
      const key = actorKey(actor)
      let node = this.agentActive.get(containerId)
      if (!node || !(node.agents instanceof Map)) {
        node = { agents: new Map(), since: Date.now() }
        this.agentActive.set(containerId, node)
      }
      const prev = node.agents.get(key)
      const now = Date.now()
      clearTimeout(prev?._timer)
      node.agents.set(key, { active: true, actor: key, tabId: prev?.tabId || null, op, since: prev?.since || now, at: now, ops: prev?.ops || 1, pinned: true })
      this._emitAgent(containerId)
      return this.agentActiveOf(containerId)
    }
    this._stopAgentActive(containerId)
    return null
  },

  /**
   * 聚合一条对外记录：
   *   tabId = 最近动过的页签（老字段，兼容）；tabs = 所有正在被操作的页签（渲染层按它点亮）
   *   agents = 每个 Agent 的明细（actor / tabId / at）
   */
  agentActiveOf(containerId) {
    const node = this.agentActive.get(containerId)
    if (!node || !node.agents || !node.agents.size) return null
    const list = [...node.agents.values()]
      .map((r) => ({ actor: r.actor, tabId: r.tabId, op: r.op, detail: r.detail || '', since: r.since, at: r.at, ops: r.ops, pinned: !!r.pinned }))
      .sort((a, b) => b.at - a.at)
    const tabs = [...new Set(list.map((x) => x.tabId).filter(Boolean))]
    const latest = list[0]
    return {
      active: true,
      tabId: latest.tabId || null,
      tabs,
      agents: list,
      count: list.length,
      op: latest.op,
      detail: latest.detail || '',
      since: Math.min(...list.map((x) => x.since || x.at)),
      at: latest.at,
      ops: list.reduce((n, x) => n + (x.ops || 1), 0),
      pinned: list.some((x) => x.pinned),
    }
  },

  /**
   * 统一的活动状态：容器维度 + 页签维度。
   * v2 UI 的接管光效直接读 containers/tabs，不再自己从 active 数组里推导。
   */
  agentActivityState() {
    const containers = {}
    const tabs = {}
    for (const containerId of this.agentActive.keys()) {
      const rec = this.agentActiveOf(containerId)
      if (!rec) continue
      containers[containerId] = rec
      for (const tabId of rec.tabs || []) {
        const hits = (rec.agents || []).filter((a) => a.tabId === tabId)
        if (!hits.length) continue
        const latest = hits[0]
        tabs[tabId] = {
          containerId,
          tabId,
          actor: latest.actor,
          op: latest.op,
          detail: latest.detail || '',
          since: Math.min(...hits.map((x) => x.since || x.at)),
          at: latest.at,
          ops: hits.reduce((n, x) => n + (x.ops || 1), 0),
          count: hits.length,
          pinned: hits.some((x) => x.pinned),
        }
      }
    }
    return { containers, tabs }
  },

  /** 全部正在被 Agent 操作的容器（渲染层启动时同步用） */
  agentActivitySnapshot() {
    return [...this.agentActive.keys()]
      .map((id) => ({ containerId: id, rec: this.agentActiveOf(id) }))
      .filter((x) => x.rec)
  },

  _stopAgentActive(containerId) {
    const node = this.agentActive.get(containerId)
    if (!node) return
    const cleared = []
    if (node.agents) {
      for (const [k, r] of node.agents.entries()) {
        clearTimeout(r._timer)
        cleared.push({ containerId, tabId: r.tabId || null, actor: k })
      }
    }
    this.agentActive.delete(containerId)
    for (const item of cleared) {
      try { this.onAgentActivityCleared?.(item) } catch {}
    }
    this._emitAgent(containerId)
  },

  _emitAgent(containerId) {
    const rec = this.agentActiveOf(containerId)
    const payload = {
      containerId,
      rec: rec || { active: false },
      ...this.agentActivityState(),
    }
    const sent = new Set()
    const sendTo = (wc) => {
      if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return
      const id = wc.id
      if (id != null) {
        if (sent.has(id)) return
        sent.add(id)
      }
      try { wc.send('fxk:agent-activity', payload) } catch {}
    }
    sendTo(this.win?.webContents)
    try {
      const BrowserWindow = browserWindowClass()
      const windows = BrowserWindow?.getAllWindows?.() || []
      for (const win of windows) sendTo(win?.webContents)
    } catch {}
  },
}
