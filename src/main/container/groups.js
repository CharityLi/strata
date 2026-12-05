/**
 * 页签分组：规则匹配（网址片段）、自动归组、分组增删改、组内排序、整组折叠。
 * 从 ContainerManager 原型上拆出来（Object.assign 注入），通过 this.items / this.save() / this.touch() 访问实例。
 */
import fs from 'node:fs'
import { GROUP_COLORS, AGENT_GROUP_COLOR, AGENT_AUTO_GROUP, AUTO_GROUP_SPEC, urlMatchesPattern, normalizeGroupRules, normalizeShortcuts } from './group-rules.js'
import { nid } from './util.js'

export const groupOps = {
  // ---------- 手动分组规则（groupRules：只有录入的网址才归组） ----------
  /** 当前生效的分组规则列表 */
  groupRules() {
    const s = this.readSettings()
    return Array.isArray(s.groupRules) ? s.groupRules : []
  },
  /** 网址命中第一条规则的任一 pattern 即返回该规则；都不命中返回 null（=不进任何分组）。 */
  matchGroupRule(url) {
    const list = this.groupRules()
    if (!list.length) return null
    const u = String(url || "")
    if (!/^(https?|file):/i.test(u)) return null   // about:blank / devtools / 空页不参与
    for (const r of list) {
      for (const p of r.rules || []) if (urlMatchesPattern(u, p)) return r
    }
    return null
  },
  /** 拿到（不存在就创建）某条规则在容器内的分组。人工改过颜色的组不再被规则覆盖颜色。 */
  ensureRuleGroup(containerId, rule) {
    const c = this.items.get(containerId)
    if (!c || !rule) return null
    for (const g of c.groups.values()) {
      if (g.ruleId !== rule.id) continue
      let dirty = false
      if (g.name !== rule.name) { g.name = rule.name; dirty = true }
      if (!g.colorTouched && g.color !== rule.color) { g.color = rule.color; dirty = true }
      if (dirty) this.save()
      return g
    }
    for (const g of c.groups.values()) {
      if (g.name !== rule.name) continue       // 人工先建了同名组：直接接过来用
      g.ruleId = rule.id
      if (!g.colorTouched) g.color = rule.color
      delete g.auto
      this.save()
      return g
    }
    const created = this.createGroup(containerId, rule.name, null, rule.color)
    const cc = this.items.get(containerId)
    const g = created ? cc.groups.get(created.id) : null
    if (g) { g.ruleId = rule.id; delete g.auto; this.save() }
    return g
  },
  /**
   * 自动分组模式下，命中网址规则的页签归属由「规则」锁定：
   * 不允许拖出分组、不允许移到别的组（想自由拖动请在设置里切换成「手动分组」）。
   * 返回锁定到的规则组，未锁定返回 null。
   */
  lockedRuleGroup(c, t) {
    if (!this._settings) this.readSettings()
    if (!c || !t || t.pinned) return null
    if (this._settings.groupMode === "manual") return null
    const rule = this.matchGroupRule(t.url)
    if (!rule) return null
    return this.ensureRuleGroup(c.id, rule) || null
  },
  /**
   * 单个页签按规则归组。
   * - 命中规则：进对应分组（分组不存在就建）。
   * - 没命中：不进任何分组；只有原本待在「规则组」里的页签会被移出，人工分组的原封不动。
   * - t.noRuleGroup = 人工动过（拖出/拖到别的组），规则不再抢回，直到「重新按规则分组」。
   */
  applyGroupRules(containerId, tabId, opts = {}) {
    // 手动分组模式：一律不自动归类，页签归属只由人工拖动决定
    // （用 _settings 缓存，避免每个页签都读一次盘；readSettings/patchSettings 会刷新它）
    if (!this._settings) this.readSettings()
    if (this._settings.groupMode === "manual") return null
    const c = this.items.get(containerId)
    const t = c && c.tabs.get(tabId)
    if (!t || t.pinned) return null
    if (t.noRuleGroup && !opts.force) return null
    const rule = this.matchGroupRule(t.url)
    const cur = t.groupId ? c.groups.get(t.groupId) : null
    if (!rule) {
      if (cur && cur.ruleId) { t.groupId = null; this.save(); this.touch(); return { removed: cur.name } }
      return null
    }
    const g = this.ensureRuleGroup(containerId, rule)
    if (!g) return null
    if (cur && cur.id === g.id) return null
    t.groupId = g.id
    this.save(); this.touch()
    return { group: g.name }
  },
  /** 整个容器按规则重判一遍（启动、改规则时调用）。 */
  applyGroupRulesAll(containerId, opts = {}) {
    const c = this.items.get(containerId)
    if (!c) return 0
    let n = 0
    for (const t of [...c.tabs.values()]) if (this.applyGroupRules(containerId, t.id, opts)) n++
    if (n) { this._reorderAutoGroups(c, true); this.save(); this.touch() }
    return n
  },
  /** 兼容旧调用点：单页签归组，返回分组名或 null。 */
  autoGroupTab(containerId, tabId) {
    if (this._suppressAutoGroup) return null
    const c = this.items.get(containerId)
    const t = c && c.tabs.get(tabId)
    if (!t) return null
    const r = this.applyGroupRules(containerId, tabId)
    if (!r || !r.group) return null
    this._reorderAutoGroups(c, true)
    return r.group
  },
  /** 兼容旧调用点：整容器归组。 */
  autoGroupContainer(containerId) {
    return this.applyGroupRulesAll(containerId)
  },
  /** 分组顺序：规则组按规则顺序 → 人工组（保持原相对顺序）→ Agent Auto 永远最后。 */
  _reorderAutoGroups(c, force = false) {
    if (!c) return false
    const list = this.groupRules()
    if (!force && !list.length) return false
    const rankOf = (g) => {
      if (g.name === AGENT_AUTO_GROUP) return 1e5
      const i = list.findIndex((r) => r.id === g.ruleId || r.name === g.name)
      return i < 0 ? 9e4 : i
    }
    const seq = [...c.groups.values()]
      .map((g, i) => ({ g, i }))
      .sort((x, y) => (rankOf(x.g) - rankOf(y.g)) || (x.i - y.i))
      .map((x) => x.g)
    const cur = [...c.groups.keys()]
    if (seq.length === cur.length && seq.every((g, i) => cur[i] === g.id)) return false
    c.groups.clear()
    for (const g of seq) c.groups.set(g.id, g)
    return true
  },
  /**
   * 首次升级迁移：旧版「CRM / Backstages 自动分组」转成两条手动规则，行为不变、但从此可改可删。
   * 全新用户（从没开过自动分组、也没有这两个组）不会凭空多出规则。
   */
  migrateGroupRules() {
    const s = this.readSettings()
    if (Array.isArray(s.groupRules) && s.groupRules.length) return 0
    const hadAuto = s.autoGroup === true || [...this.items.values()].some((c) => [...c.groups.values()].some((g) => g.auto))
    if (!hadAuto) return 0
    const rules = normalizeGroupRules([
      { id: "grule_crm", name: AUTO_GROUP_SPEC.crm.name, color: AUTO_GROUP_SPEC.crm.color, rules: ["fxiaoke.com/XV/UI/Home", "fxiaoke.com/XV/Home"] },
      { id: "grule_backstage", name: AUTO_GROUP_SPEC.backstage.name, color: AUTO_GROUP_SPEC.backstage.color, rules: ["fxiaoke.com/XV/UI/manage"] },
    ])
    this._settings = { ...s, groupRules: rules, autoGroup: false, forceGroup: false, autoSort: false }
    try { fs.writeFileSync(this.settingsFile, JSON.stringify(this._settings, null, 2)) } catch (e) { console.error("[settings]", e?.message) }
    for (const c of this.items.values()) {
      for (const g of c.groups.values()) {
        if (g.name === AUTO_GROUP_SPEC.crm.name) g.ruleId = "grule_crm"
        else if (g.name === AUTO_GROUP_SPEC.backstage.name) g.ruleId = "grule_backstage"
        delete g.auto
      }
      this._reorderAutoGroups(c, true)
    }
    this.save()
    return rules.length
  },
  /** 「重新按规则分组」：清掉一切人工标记，纯按规则重判每个页签归属并重排分组顺序。 */
  resetAutoGroupMarks() {
    let n = 0
    for (const c of this.items.values()) {
      for (const t of c.tabs.values()) {
        if (t.noAutoGroup) { t.noAutoGroup = false; n++ }
        if (t.noRuleGroup) { t.noRuleGroup = false; n++ }
        if (t.manualGroup) { t.manualGroup = false; n++ }
      }
      for (const t of [...c.tabs.values()]) {
        if (t.pinned) { if (t.groupId) { t.groupId = null; n++ } continue }
        const cur = t.groupId ? c.groups.get(t.groupId) : null
        const rule = this.matchGroupRule(t.url)
        if (!rule) {
          // 只把「规则组」里的页签移出；人工建的分组原封不动（修：未命中规则的网址不该被清出人工分组）
          if (cur && cur.ruleId) { t.groupId = null; n++ }
          continue
        }
        // 人工分组优先：不把用户手工归组的页签搬去规则组
        if (cur && !cur.ruleId) continue
        const g = this.ensureRuleGroup(c.id, rule)
        if (g && t.groupId !== g.id) { t.groupId = g.id; n++ }
      }
      if (this._reorderAutoGroups(c, true)) n++
    }
    if (n) this.save()
    this.touch()
    return n
  },
  createGroup(containerId, name, tabId, color) {
    const c = this.items.get(containerId)
    if (!c) return null
    const id = nid('g')
    const used = new Set([...c.groups.values()].map((g) => g.color))
    const pick =
      color ||
      GROUP_COLORS.find((x) => !used.has(x)) ||
      GROUP_COLORS[c.groups.size % GROUP_COLORS.length]
    const g = { id, name: name || '新分组', color: pick, collapsed: false }
    // 新建的分组排在所有分组之下、Agent Auto 之上（m10506）
    const rest = [...c.groups.entries()]
    const agentAt = rest.findIndex(([, v]) => v.name === AGENT_AUTO_GROUP)
    c.groups.clear()
    if (agentAt < 0) {
      for (const [k, v] of rest) c.groups.set(k, v)
      c.groups.set(id, g)
    } else {
      for (const [k, v] of rest.slice(0, agentAt)) c.groups.set(k, v)
      c.groups.set(id, g)
      for (const [k, v] of rest.slice(agentAt)) c.groups.set(k, v)
    }
    if (tabId && c.tabs.has(tabId)) {
      const t = c.tabs.get(tabId)
      // 自动分组模式下命中网址规则的页签不搬进新建分组（规则优先），保持原规则组
      const locked = this.lockedRuleGroup(c, t)
      t.groupId = locked ? locked.id : id
    }
    this.save(); this.touch()
    return { id }
  },
  /** 拿到（不存在就创建）Agent 专用的分组；name 省略时用「Agent Auto」。 */
  ensureAgentGroup(containerId, name = AGENT_AUTO_GROUP) {
    const c = this.items.get(containerId)
    if (!c) return null
    for (const g of c.groups.values()) if (g.name === name) return g
    const created = this.createGroup(containerId, name, null, AGENT_GROUP_COLOR)
    const cc = this.items.get(containerId)
    if (created && cc) this._reorderAutoGroups(cc)
    return created ? cc?.groups.get(created.id) : null
  },
  /** 人工改分组颜色：只接受 6 个人工色 + Agent 绿。 */
  setGroupColor(containerId, groupId, color) {
    const g = this.items.get(containerId)?.groups.get(groupId)
    if (!g) return false
    if (color !== AGENT_GROUP_COLOR && !GROUP_COLORS.includes(color)) return false
    g.color = color
    g.colorTouched = true   // 人工改过色，规则再改颜色时不覆盖
    this.save(); this.touch(); return true
  },
  /** 分组长按拖动排序：按传入的 groupId 顺序重排（缺失的补末尾）。 */
  reorderGroups(containerId, ids) {
    const c = this.items.get(containerId)
    if (!c || !Array.isArray(ids)) return false
    const next = new Map()
    for (const id of ids) {
      const g = c.groups.get(id)
      if (g && !next.has(id)) next.set(id, g)
    }
    for (const [k, v] of c.groups) if (!next.has(k)) next.set(k, v)
    if (next.size !== c.groups.size) return false
    c.groups = next
    this.save(); this.touch(); return true
  },
  renameGroup(containerId, groupId, name) {
    const g = this.items.get(containerId)?.groups.get(groupId)
    if (!g) return false
    g.name = String(name || '').slice(0, 30)
    this.save(); this.touch(); return true
  },
  toggleGroup(containerId, groupId) {
    const g = this.items.get(containerId)?.groups.get(groupId)
    if (!g) return false
    g.collapsed = !g.collapsed
    this.save(); this.touch(); return true
  },
  deleteGroup(containerId, groupId, closeTabs = false) {
    const c = this.items.get(containerId)
    const g = c?.groups.get(groupId)
    if (!g) return false
    const members = [...c.tabs.values()].filter((t) => t.groupId === groupId)
    for (const t of members) {
      if (closeTabs) this.closeTab(containerId, t.id)
      else { t.groupId = null; t.noAutoGroup = true; t.noRuleGroup = true; t.manualGroup = false }
    }
    c.groups.delete(groupId)
    this.save(); this.touch(); return true
  },
  /**
   * 人工分组（没有绑定规则的那种）的快捷网址，存在分组自己身上、随容器落盘。
   * 规则组的快捷网址挂在 rules 里（见 group-rules.js），设置面板改一次全容器生效。
   */
  setGroupShortcuts(containerId, groupId, list) {
    const g = this.items.get(containerId)?.groups.get(groupId)
    if (!g) return false
    g.shortcuts = normalizeShortcuts(list)
    this.save(); this.touch(); return true
  },
  moveTabToGroup(containerId, tabId, groupId) {
    const c = this.items.get(containerId)
    const t = c && c.tabs.get(tabId)
    if (!t) return { ok: false }
    const want = groupId || null
    // 自动分组模式下命中规则的页签被规则锁定：移出/移到别的组会被弹回原规则组
    const locked = this.lockedRuleGroup(c, t)
    if (locked) {
      const bounced = want !== locked.id
      t.groupId = locked.id
      t.noRuleGroup = false
      t.noAutoGroup = false
      t.manualGroup = false
      this.save(); this.touch()
      return { ok: true, locked: bounced ? locked.name : null }
    }
    t.groupId = want
    // 人工动过分组就不再让「按网址规则归组」插手（noRuleGroup），直到「重新按规则分组」
    t.noAutoGroup = !t.groupId
    t.noRuleGroup = true
    t.manualGroup = !!t.groupId
    if (t.groupId) t.pinned = false
    this.save(); this.touch()
    return { ok: true, locked: null }
  },
}
