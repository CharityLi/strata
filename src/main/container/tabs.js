/**
 * 页签生命周期：新建 / 关闭 / 激活 / 元信息更新 / 复制 / 跨容器搬移 / 置顶 / 组内排序 / 最近关闭。
 * 从 ContainerManager 原型上拆出来（Object.assign 注入），通过 this.items / this.save() / this.touch() 访问实例。
 */
import { webContents } from 'electron'
import { START_PAGE_URL, isBlankTabUrl } from './paths.js'
import { DEFAULT_SETTINGS } from './settings-defaults.js'
import { normalizeGroupRules } from './group-rules.js'
import { nid } from './util.js'

const DEFAULT_URL = START_PAGE_URL

const FXK_HOST_RE = /^https?:\/\/([^/]+\.)?fxiaoke\.com(\/|$|:)/i
const TITLE_BADGE_RE = /^(?:\s*[(\[（【]\s*\d+\+?\s*[)\]）】]\s*)+/

function isGenericFxTitle(title) {
  const clean = String(title || '').replace(TITLE_BADGE_RE, '').trim()
  return !clean || /^(?:纷享销客|纷享|fxiaoke)$/i.test(clean)
}

function fxRouteFallbackTitle(url) {
  const u = String(url || '')
  if (!FXK_HOST_RE.test(u)) return ''
  let decoded = u
  try { decoded = decodeURIComponent(u) } catch {}
  if (/#paasapp\/index\/=\/appId_CRM\b/i.test(decoded)) return 'CRM 首页'
  if (/#paasapp\/store\b/i.test(decoded)) return '应用中心'
  if (/service_report_manage/i.test(decoded)) return '服务报告管理'
  if (/#app\/workorder\b/i.test(decoded)) return '工单应用'
  if (/#crmmanage\/=\/module-sysobject\b/i.test(decoded)) return '预设对象管理'
  if (/#crmmanage\/=\/module-myobject\b/i.test(decoded)) return '自定义对象管理'
  if (/#crmmanage\/=\/module-rolemanage\b/i.test(decoded)) return '业务功能权限'
  if (/#erpdss\/policy\b/i.test(decoded)) return '数据集成流'
  if (/#department\b/i.test(decoded)) return '部门与员工'
  const objM = /#paasapp\/(?:list|detail)\/=\/[^/]+\/([A-Za-z0-9_]+)/i.exec(decoded)
  if (objM) return objM[1]
  return ''
}

function fxRouteKey(url) {
  const u = String(url || '')
  const hashIdx = u.indexOf('#')
  if (hashIdx >= 0) return u.slice(0, hashIdx) + u.slice(hashIdx).split('?')[0]
  return u.split('?')[0]
}

export const tabOps = {
  /**
   * 新建网页标签。
   * opts.background = true 时不改动 activeTabId / activeId —— 用户界面完全不动，
   * 供 Agent 静默开页签（默认仍然切过去，符合人工点击 + 的行为）。
   */
  createTab(containerId, url, opts = {}) {
    const c = this.items.get(containerId)
    if (!c) return null
    const id = nid('t')
    const target = this.resolveNewTabUrl(url)
    const afterId = opts.afterTabId && c.tabs.has(opts.afterTabId) ? opts.afterTabId : null
    const refTab = afterId ? c.tabs.get(afterId) : null
    // opts.groupId：在指定分组里打开（收藏项点击、分组内页签开新窗口都用它）
    const explicitGroup = opts.groupId && c.groups.has(opts.groupId) ? opts.groupId : null
    const entry = { id, url: target, title: '', pinned: false, groupId: explicitGroup, zoom: 1, dirty: false }
    if (afterId) {
      const next = new Map()
      for (const [k, v] of c.tabs) {
        next.set(k, v)
        if (k === afterId) next.set(id, entry)
      }
      c.tabs = next
    } else {
      c.tabs.set(id, entry)
    }
    if (opts.background) {
      if (!c.activeTabId || !c.tabs.has(c.activeTabId)) c.activeTabId = id
    } else {
      c.activeTabId = id
      this.activeId = containerId
    }
    if (explicitGroup) {
      // 人工指定了分组：按人工归属对待，网址规则不再抢回去；分组若折叠着就展开，否则用户看不到新页签
      entry.noRuleGroup = true
      entry.manualGroup = true
      const g = c.groups.get(explicitGroup)
      if (g && g.collapsed) g.collapsed = false
    } else {
      this.autoGroupTab(containerId, id)
      // 紧跟当前页签打开且未命中其他自动分组规则时，继承当前页签所在分组，确保视觉位置紧贴下方
      if (!entry.groupId && opts.inheritGroup !== false && refTab && !refTab.pinned && refTab.groupId && c.groups.has(refTab.groupId)) {
        entry.groupId = refTab.groupId
        entry.manualGroup = true
        const g = c.groups.get(refTab.groupId)
        if (g && g.collapsed) g.collapsed = false
      }
    }
    this.save(); this.touch()
    // 后台（Agent 静默）新建的页签：立刻让渲染层把 webview 建起来开始加载，
    // 别等 Agent 第一次操作这个页签时才现场冷启动（那是「打开页签很慢」的主要来源）。
    if (opts.background) this.warmView?.(containerId, id)
    return { id, url: target, title: '', groupId: entry.groupId || null }
  },
  closeTab(containerId, tabId, opts = {}) {
    const c = this.items.get(containerId)
    if (!c || !c.tabs.has(tabId)) return false
    if (!opts.silent) this.pushRecentClosed(c.tabs.get(tabId))
    // 关闭前先记下**视觉顺序**里的位置：侧栏是「固定 → 各分组 → 未分组」，
    // 与 Map 插入顺序完全不同（以前用 Map 顺序，关掉一个页签会跳到很远的地方）。
    const visOrder = this.tabVisualOrder(c)
    const visIdx = visOrder.indexOf(tabId)
    c.tabs.delete(tabId)
    this.tabWc.delete(tabId)
    if (!c.tabs.size) {
      const id = nid('t')
      c.tabs.set(id, { id, url: DEFAULT_URL, title: '', pinned: false, groupId: null, zoom: 1 })
      c.activeTabId = id
    } else if (c.activeTabId === tabId) {
      // 关掉当前页签后由谁接管：取**视觉上相邻**的那个（先下一个、再上一个），
      // 和 Chrome/Safari 一致；绝不跳到「最后一个页签」那种八竿子打不着的位置。
      c.activeTabId = this.nextTabAfterClose(c, visOrder, visIdx) || [...c.tabs.keys()][0]
    }
    this.save(); this.touch(); return true
  },

  /**
   * 页签的**视觉顺序**，必须与侧栏渲染顺序一致：
   * 固定页签（顶部方格网）→ 各分组（按分组顺序，组内按页签顺序）→ 未分组页签（最底部）。
   * 侧栏 src/renderer/panels/render.js 的 renderTabs() 就是按这个规则画的。
   */
  tabVisualOrder(c) {
    const all = [...c.tabs.values()]
    const seq = []
    const seen = new Set()
    for (const t of all) if (t.pinned) { seq.push(t.id); seen.add(t.id) }
    for (const g of c.groups.values()) {
      for (const t of all) if (!seen.has(t.id) && t.groupId === g.id) { seq.push(t.id); seen.add(t.id) }
    }
    for (const t of all) if (!seen.has(t.id)) seq.push(t.id)
    return seq
  },

  /**
   * 关闭页签后的接管者。visOrder/visIdx 是**关闭前**的视觉顺序与位置：
   * ① 先往后找第一个可见（不在折叠分组里）的；② 再往前找；
   * ③ 剩下的全在折叠分组里 → 取相邻那个并展开它所在的分组（否则用户以为页签凭空消失了）。
   */
  nextTabAfterClose(c, visOrder, visIdx) {
    const visible = (id) => {
      const t = c.tabs.get(id)
      if (!t) return false
      const g = t.groupId ? c.groups.get(t.groupId) : null
      return !(g && g.collapsed)
    }
    const after = []
    const before = []
    for (let i = visIdx + 1; i < visOrder.length; i++) if (c.tabs.has(visOrder[i])) after.push(visOrder[i])
    for (let i = visIdx - 1; i >= 0; i--) if (c.tabs.has(visOrder[i])) before.push(visOrder[i])
    const next = after.find(visible) || before.find(visible)
    if (next) return next
    const fallback = after[0] || before[0] || null
    if (fallback) {
      const t = c.tabs.get(fallback)
      const g = t && t.groupId ? c.groups.get(t.groupId) : null
      if (g && g.collapsed) g.collapsed = false
    }
    return fallback
  },
  activateTab(containerId, tabId, opts = {}) {
    const c = this.items.get(containerId)
    if (!c || !c.tabs.has(tabId)) return false
    c.activeTabId = tabId
    // 独立窗口里切页签只改这个容器自己的 activeTabId；主窗口的「当前容器」不能被它带走
    if (!opts.keepActive) this.activeId = containerId
    this.save(); this.touch(); return true
  },
  setTabMeta(tabId, patch) {
    for (const c of this.items.values()) {
      const t = c.tabs.get(tabId)
      if (t) {
        const nextPatch = { ...(patch || {}) }
        const urlChanged = typeof nextPatch.url === 'string' && nextPatch.url !== t.url
        const targetUrl = typeof nextPatch.url === 'string' ? nextPatch.url : t.url
        if (typeof nextPatch.title === 'string' && FXK_HOST_RE.test(targetUrl || '')) {
          const incomingGeneric = isGenericFxTitle(nextPatch.title)
          const currentSpecific = !!t.title && !isGenericFxTitle(t.title)
          const sameRoute = !urlChanged || fxRouteKey(targetUrl) === fxRouteKey(t.url)
          if (incomingGeneric) {
            if (currentSpecific && sameRoute) {
              // 纷享消息推送或重载时常把标题冲成「(xx) 纷享销客」，同路由下保留原具体标题
              delete nextPatch.title
            } else {
              const fallback = fxRouteFallbackTitle(targetUrl)
              if (fallback) nextPatch.title = fallback
            }
          }
        }
        Object.assign(t, nextPatch)
        // 导航到新地址 = 上一页的半截内容已经没了，脏标记跟着清掉
        if (urlChanged) t.dirty = false
        this.save()
        this.touch()
        // 页面加载/SSO 跳转过程中会连续触发多次中间 URL 变更：
        // 立刻跑 autoGroupTab 会把页签先踢出规则组（跳到底部未分组），几百毫秒后再拉回原组，
        // 导致左侧页签在加载时上下乱跳。这里按 tabId 防抖 1200ms，等 URL 稳定后再归组。
        if (urlChanged) this._scheduleAutoGroup(c.id, tabId)
        return true
      }
    }
    return false
  },
  _scheduleAutoGroup(containerId, tabId, delayMs = 1200) {
    if (!this._autoGroupTimers) this._autoGroupTimers = new Map()
    const prev = this._autoGroupTimers.get(tabId)
    if (prev) clearTimeout(prev)
    const timer = setTimeout(() => {
      this._autoGroupTimers?.delete(tabId)
      try {
        const c = this.items.get(containerId)
        if (!c || !c.tabs.has(tabId)) return
        this.autoGroupTab(containerId, tabId)
      } catch {}
    }, delayMs)
    timer.unref?.()
    this._autoGroupTimers.set(tabId, timer)
  },
  /**
   * 标记「这个页签里用户动过内容」（敲过键盘、粘贴过），渲染层据此做智能保活：
   * 未提交的订单表单 / 写了一半的代码页，不能因为 LRU 就把渲染进程销毁。
   * 只在真正变化时写盘，避免每次按键都落一次 settings/containers.json。
   */
  markTabDirty(tabId, on = true) {
    const found = this.findTab(tabId)
    if (!found) return false
    const t = found.tab
    if (!!t.dirty === !!on) return false
    t.dirty = !!on
    this.save()
    this.touch()
    return true
  },
  /** 复制页签：同一容器内新建一个 url/标题相同的页签，紧挨原页签之后。 */
  duplicateTab(containerId, tabId) {
    const c = this.items.get(containerId)
    const src = c && c.tabs.get(tabId)
    if (!src) return null
    const id = nid('t')
    const copy = { id, url: src.url, title: src.title || '', pinned: !!src.pinned, groupId: src.groupId || null, noAutoGroup: !!src.noAutoGroup }
    const next = new Map()
    for (const [k, v] of c.tabs) {
      next.set(k, v)
      if (k === tabId) next.set(id, copy)
    }
    if (!next.has(id)) next.set(id, copy)
    c.tabs = next
    c.activeTabId = id
    this.activeId = containerId
    this.save(); this.touch()
    return { id, url: copy.url, title: copy.title }
  },
  togglePin(containerId, tabId) {
    const c = this.items.get(containerId)
    const t = c && c.tabs.get(tabId)
    if (!t) return false
    t.pinned = !t.pinned
    if (t.pinned) t.groupId = null
    this.save(); this.touch(); return true
  },
  findTab(tabId) {
    for (const c of this.items.values()) {
      const t = c.tabs.get(tabId)
      if (t) return { container: c, tab: t }
    }
    return null
  },
  publicTab(t) {
    let title = t.title || ''
    if (FXK_HOST_RE.test(t.url || '') && isGenericFxTitle(title)) {
      const fallback = fxRouteFallbackTitle(t.url)
      if (fallback) title = fallback
    }
    return {
      id: t.id,
      url: t.url,
      title,
      pinned: !!t.pinned,
      groupId: t.groupId || null,
      favicon: t.favicon || '',
      zoom: t.zoom || 1,
      dirty: !!t.dirty,
      hasWc: this.tabWc.has(t.id),
    }
  },
  /** 左侧网页拖动排序：order = [{id, groupId, pinned}]（也兼容纯 tabId 字符串数组），同时决定归属分组。 */
  reorderTabs(containerId, order) {
    const c = this.items.get(containerId)
    if (!c || !Array.isArray(order)) return false
    const next = new Map()
    let lockedCount = 0
    for (const it of order) {
      const isStr = typeof it === 'string'
      const id = isStr ? it : it?.id
      const t = c.tabs.get(id)
      if (!t || next.has(t.id)) continue
      if (!isStr) {
        const wasGroup = t.groupId || null
        t.pinned = !!it.pinned
        let gid = t.pinned ? null : (it.groupId || null)
        // 自动分组模式下命中网址规则的页签被规则锁定：拖出去会自动弹回原分组
        const locked = this.lockedRuleGroup(c, t)
        if (locked) {
          if ((gid || null) !== locked.id) lockedCount++
          gid = locked.id
          t.noRuleGroup = false
          t.noAutoGroup = false
          t.manualGroup = false
        } else if ((gid || null) !== wasGroup) {
          // 拖动排序是人工决定归属：打 noRuleGroup，别让「按网址规则归组」再抢回去
          t.noAutoGroup = !gid
          t.noRuleGroup = true
          t.manualGroup = !!gid
        }
        t.groupId = gid
      }
      next.set(t.id, t)
    }
    for (const [k, v] of c.tabs) if (!next.has(k)) next.set(k, v)
    c.tabs = next
    if (lockedCount) { this._reorderAutoGroups(c, true) }
    this.save(); this.touch()
    return { ok: true, locked: lockedCount }
  },
  /** 清空一个容器的所有页签与分组，只留一个起始页（工作区恢复用）。不走 closeTab，避免污染「最近关闭」。 */
  closeAllTabsOf(containerId, opts = {}) {
    const c = this.items.get(containerId)
    if (!c) return false
    for (const t of c.tabs.values()) {
      this.tabWc.delete(t.id)
      try { this.viewRects?.delete?.(t.id) } catch {}
      try { this.power?.forget?.(t.id) } catch {}
    }
    c.tabs.clear()
    c.groups.clear()
    if (opts.keepPlaceholder === false) {
      // 工作区恢复：不要补「新标签页」占位，否则每容器会多一个页签
      c.activeTabId = null
    } else {
      const id = nid('t')
      c.tabs.set(id, { id, url: DEFAULT_URL, title: '', pinned: false, groupId: null, zoom: 1 })
      c.activeTabId = id
    }
    this.save()
    return true
  },
  /** 记一条「最近关闭」（起始页用）。只记真实网页，起始页（含 limestart 空白页）/ about: 之类不记。 */
  pushRecentClosed(tab) {
    if (!tab) return
    const url = String(tab.url || '')
    if (!/^https?:/i.test(url) || isBlankTabUrl(url)) return
    this.recentClosed = [{ url, title: tab.title || url, at: Date.now() }]
      .concat(this.recentClosed.filter((x) => x.url !== url))
      .slice(0, 20)
    try { fs.writeFileSync(this.recentClosedFile, JSON.stringify(this.recentClosed, null, 2)) } catch {}
  },
}
