import { app, session, webContents } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

// 常量与纯函数按职能拆到 src/main/container/ 下；这里只保留 import + re-export，
// 保证 index.js / gateway.js 既有的 './container-manager.js' 导入路径不变。
import { NEWTAB_URL, START_PAGE_URL, isBlankTabUrl, resolveStartPageUrl } from './container/paths.js'
import { encStr, decStr, decLegacy } from './container/encoding.js'
import { configureSession, applySessionAcceptLanguages } from './container/ua.js'
import { normalizeRegionProfileId } from '../shared/region-profiles.js'
import { applySessionRegion } from './region-profile.js'
import { GROUP_COLORS, AGENT_GROUP_COLOR, AGENT_AUTO_GROUP, AUTO_GROUP_ORDER, AUTO_GROUP_SPEC, classifyFxkUrl, urlMatchesPattern, normalizeGroupRules } from './container/group-rules.js'
import { AGENT_ACTIVE_TTL, DEFAULT_SETTINGS } from './container/settings-defaults.js'
import { normalizeCustomSearchEngines, getAllSearchEngines, DEFAULT_SEARCH_ENGINE_ID } from '../shared/search-engines.js'
import { nid } from './container/util.js'
import { webviewRegistry } from './container/webviews.js'
import { groupOps } from './container/groups.js'
import { tabOps } from './container/tabs.js'
import { agentActivity } from './container/agent-activity.js'

export { NEWTAB_URL, START_PAGE_URL } from './container/paths.js'
export { CHROME_VERSION, CHROME_MAJOR, CHROME_UA, DEFAULT_UA, configureSession } from './container/ua.js'
export { GROUP_COLORS, AGENT_GROUP_COLOR, AGENT_AUTO_GROUP, AUTO_GROUP_ORDER, AUTO_GROUP_SPEC, classifyFxkUrl, urlMatchesPattern, normalizeGroupRules } from './container/group-rules.js'
export { AGENT_ACTIVE_TTL, DEFAULT_SETTINGS } from './container/settings-defaults.js'

// 默认页签一律是空白起始页：新建容器 / 新建页签 / 关到空 都打开 limestart。
// 需要纷享销客就显式传 url，或由登录自动跳转逻辑接管。
const DEFAULT_URL = START_PAGE_URL

/**
 * 容器主题色归一化：只接受 #rgb / #rrggbb。
 * 空串 = 不设置，由渲染层按容器 id 自动取色（老数据保持原样）。
 */
export function normalizeContainerColor(v) {
  const s = String(v ?? '').trim()
  if (!s) return ''
  if (/^#[0-9a-f]{3}$/i.test(s)) return '#' + s.slice(1).split('').map((ch) => ch + ch).join('').toLowerCase()
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase()
  return ''
}

// 容器主题色色板（顺序与渲染层 panels/render.js 的 CONTAINER_COLORS 保持一致）。
// 不含 #22c55e：绿色留给 Agent 接管态，避免「这个容器正被 Agent 操作」和「这是绿容器」混淆。
export const CONTAINER_COLORS = [
  '#3b82f6', // 蓝
  '#8b5cf6', // 紫
  '#ec4899', // 粉
  '#f59e0b', // 橙
  '#06b6d4', // 青
  '#ef4444', // 红
  '#14b8a6', // 青绿
  '#a855f7', // 亮紫
]

/** 新建容器时优先挑一个还没被占用的颜色；全占满就回落到按 id 自动取色 */
function pickFreeColor(used) {
  const taken = new Set(used.filter(Boolean))
  for (const c of CONTAINER_COLORS) if (!taken.has(c)) return c
  // 容器比色板还多时循环复用（只能保证尽量不撞，色板本来就只有 8 个）
  return CONTAINER_COLORS[taken.size % CONTAINER_COLORS.length] || ''
}

/**
 * 重载映射归一化：只保留「匹配片段」与「http(s) 地址」都填了的项。
 * 任一为空就丢掉 —— 空值等于没配，重建时按原地址重载（未填写不进入映射页面）。
 */
function normalizeReviveMap(input) {
  if (!Array.isArray(input)) return []
  const out = []
  for (const it of input.slice(0, 50)) {
    const match = String(it?.match ?? '').trim()
    const url = String(it?.url ?? '').trim()
    if (!match || !/^https?:\/\//i.test(url)) continue
    out.push({ match, url })
  }
  return out
}

/**
 * 网址路由规则归一化（F1）：只保留「匹配片段」与「目标容器 id」都填了的项。
 * 任一为空就丢掉 —— 空 pattern 会命中一切网址，空 containerId 会把页面路由到不存在的容器。
 */
function normalizeContainerRoutes(input) {
  if (!Array.isArray(input)) return []
  const out = []
  for (const it of input.slice(0, 200)) {
    const pattern = String(it?.pattern ?? '').trim()
    const containerId = String(it?.containerId ?? '').trim()
    if (!pattern || !containerId) continue
    const row = { id: String(it?.id ?? '').trim() || nid('cr'), pattern, containerId }
    // 只有显式 false 才记为停用，缺省不落字段（老数据/渲染层不必关心这个字段）
    if (it?.enabled === false) row.enabled = false
    out.push(row)
  }
  return out
}

/** 临时隔离容器的分区名：非 persist: 前缀 = 纯内存分区，关闭即销毁，天然不落盘。 */
const EPHEMERAL_PARTITION_PREFIX = 'temp:fxk-'
/**
 * 纯数据层：只维护 容器(partition) / 网页 的元信息。
 * 真正的页面渲染由 renderer 里的 <webview> 完成 —— 全部在 HTML 层，
 * 不存在"原生视图盖住壳 UI"的问题。
 */
export class ContainerManager {
  constructor() {
    this.items = new Map()
    /** 容器 id → {since, at, ops, tabId, op, pinned, _timer}：Agent 正在操作的容器 */
    this.agentActive = new Map()
    this.activeId = null
    this.rect = null
    this.win = null
    this.file = path.join(app.getPath('userData'), 'containers.json')
    this.memoryDir = app.getPath('userData')
    this.emit = () => {}
    this.tabWc = new Map()
    this.viewRects = new Map()      // tabId -> webContentsId
    this.pending = null
    this._autoGrouped = new Set()   // 已经跑过「首次点击自动归组」的容器
    this.settingsFile = path.join(app.getPath('userData'), 'settings.json')
    this._settings = null
    /** 删除回收站：真删除前先把容器序列化到这里，误删可恢复 */
    this.trashDir = path.join(app.getPath('userData'), 'containers-trash')
    /** 最近一次批量删除的时间戳（10 秒窗口内连删 2 个即触发保护） */
    this._delTimes = []
    /** 最近关闭的页签（起始页展示用）：[{url,title,at}] */
    this.recentClosedFile = path.join(app.getPath('userData'), 'recent-closed.json')
    this.recentClosed = []
    try {
      const raw = JSON.parse(fs.readFileSync(this.recentClosedFile, 'utf8'))
      if (Array.isArray(raw)) this.recentClosed = raw.filter((x) => x && /^https?:/i.test(x.url || '')).slice(0, 20)
    } catch {}
    /** 工作区恢复期间抑制「按网址规则自动归组」，否则布局会被规则打乱 */
    this._suppressAutoGroup = false
  }

  attachWindow(win) {
    this.win = win
    win.on('closed', () => { this.win = null })
  }

  /** 某个容器所在的窗口（独立窗口优先）：预热 / 投递页面事件都要用对窗口，否则消息飘到主窗口被过滤掉 */
  windowOf(containerId) {
    try {
      const w = this.winFor?.(containerId)
      if (w && !w.isDestroyed()) return w
    } catch {}
    return this.win
  }

  touch() {
    if (this.pending) return
    this.pending = setTimeout(() => { this.pending = null; this.emit() }, 60)
  }

  /**
   * 后台页签预热：Agent 静默开页签时渲染层不会为它建 webview（省渲染进程/省内存），
   * 于是 Agent 第一次操作这个页签时才现场建进程 + 加载整页（实测冷启动 1s 起，重 SPA 更久），
   * 表现出来就是「Agent 打开页签、读页面很慢」。这里在页签刚建出来时就让渲染层把 webview
   * 挂上开始加载，把这段冷启动挪到用户还看不到的后台时间里。
   * 300ms 一个排队发，避免一次开十几个页签同时起十几个渲染进程把机器拖死。
   */
  warmView(containerId, tabId) {
    if (!this.win || this.win.isDestroyed()) return
    if (this._suppressWarm) return
    if (this.readSettings().warmTabs === false) return
    if (!this._warmQueue) this._warmQueue = []
    if (this._warmQueue.length >= 12) return   // 队列太长没意义，剩下的仍按需懒建
    // 必须把 partition / url / zoom 一起带上：渲染层收到 ensure-view 时，store 里可能还没
    // 同步到这个刚创建的页签（touch() 推 state 与这条 IPC 是两条独立消息，React 渲染更晚）。
    // 以前只发 containerId+tabId，渲染层查不到 tab 就只能用 about:blank 建视图，
    // 表现为「strata tab 新建页签后一直停在 about:blank，要再 goto 一次才加载」。
    const found = this.findTab(tabId)
    this._warmQueue.push({
      containerId,
      tabId,
      partition: found?.container?.partition,
      url: found?.tab?.url || 'about:blank',
      zoom: found?.tab?.zoom || null,
    })
    this._pumpWarm()
  }

  _pumpWarm() {
    if (this._warmTimer || !this._warmQueue || !this._warmQueue.length) return
    const job = this._warmQueue.shift()
    try { this.windowOf(job.containerId)?.webContents.send('fxk:ensure-view', job) } catch {}
    this._warmTimer = setTimeout(() => { this._warmTimer = null; this._pumpWarm() }, 300)
  }

  // 解析一个状态文件：文件不存在 / 空文件 / JSON 坏了 / 结构不对 → null。
  // 注意区分"null"（读不出来）和"合法但零容器"（用户真的删光了）：
  // 前者要抢救，后者要尊重。
  _readJson(p) {
    let raw = ''
    try { raw = fs.readFileSync(p, 'utf8') } catch { return null }
    if (!raw.trim()) return null
    try {
      const j = JSON.parse(raw)
      return (j && Array.isArray(j.containers)) ? j : null
    } catch { return null }
  }

  // 真正读盘：主文件坏了绝不静默清空 —— 先给坏文件留档，再从 .bak 回滚。
  // 2026-11-11 事故：containers.json 写入中断后 JSON.parse 抛错，旧代码直接返回空
  // 状态并 save() 覆盖，13 个容器（连同分区里的登录态索引）一次性消失。这里补上抢救路径。
  readDisk() {
    const ok = this._readJson(this.file)
    if (ok) return ok
    if (fs.existsSync(this.file)) {
      try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const corrupt = `${this.file}.corrupt-${stamp}`
        fs.copyFileSync(this.file, corrupt)
        console.error('[store] containers.json 解析失败，坏文件已留档：' + corrupt)
      } catch (e) { console.error('[store] 坏文件留档失败', e) }
    }
    const bak = this._readJson(this.file + '.bak') || this._readJson(this.file + '.bak2')
    if (bak && bak.containers.length) {
      console.warn('[store] 已从备份回滚：' + bak.containers.length + ' 个容器')
      return bak
    }
    return { containers: [], activeId: null }
  }

  // 把当前盘上"能解析且非空"的状态滚存成 .bak / .bak2，供 readDisk 回滚。
  // 坏文件/空文件不进备份，避免把事故状态层层覆盖成新基线。
  _backupGood() {
    const cur = this._readJson(this.file)
    if (!cur || !cur.containers.length) return
    try {
      const bak = this.file + '.bak'
      if (fs.existsSync(bak)) fs.copyFileSync(bak, this.file + '.bak2')
      fs.copyFileSync(this.file, bak)
    } catch (e) { console.error('[store] 备份失败', e) }
  }

  /** 单个容器的落盘结构：save() 与删除回收站共用，避免两处字段漂移。 */
  _serializeContainer(c) {
    return {
      id: c.id,
      name: c.name,
      // 自定义主题色（'' = 未设置，渲染层按 id 自动取色）
      color: c.color || '',
      partition: c.partition,
      proxy: c.proxy,
      // 容器级地区环境预设（'' = 跟随系统，如 'us-west' / 'us-east' / 'jp' / 'sg' / 'uk'）
      region: c.region || '',
      // 不再落盘 userAgent（t44）：这是从未生效过的死字段 —— 没有任何代码拿它去 setUserAgent，
      // 也没有 UI 入口能设置它，只是每存一次盘就多一份「以为能改 UA」的错觉。
      // 真正决定 UA 的只有 container/ua.js 里由内核版本拼出来的 CHROME_UA。
      activeTabId: c.activeTabId,
      groups: [...c.groups.values()],
      certificateEnc: c.certificateEnc || '',
      // 一次性临时容器（F2）：这里也带上，便于回收站/调试识别；save() 会把它们整个过滤掉
      ephemeral: !!c.ephemeral,
      // 休眠（右键「关闭容器」）：保留页签/账号/证书，下次启动不建 webview
      sleeping: !!c.sleeping,
      tabs: [...c.tabs.values()].map((t) => ({ id: t.id, url: t.url, title: t.title, pinned: !!t.pinned, groupId: t.groupId || null, noAutoGroup: !!t.noAutoGroup, noRuleGroup: !!t.noRuleGroup, manualGroup: !!t.manualGroup, zoom: t.zoom || 1, favicon: (t.favicon && String(t.favicon).length < 100000) ? t.favicon : '' })),
    }
  }

  save() {
    // 一次性临时容器（阅后即焚）绝不落盘：重启后不留任何残影
    const containers = [...this.items.values()]
      .filter((c) => !c.ephemeral)
      .map((c) => this._serializeContainer(c))
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      // 先滚存备份，再写临时文件、最后原子 rename —— 任何一步断电/崩溃都不会留下半截 JSON
      this._backupGood()
      const tmp = this.file + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify({ containers, activeId: this.activeId }, null, 2))
      fs.renameSync(tmp, this.file)
    } catch (e) { console.error('[store]', e) }
  }

  /** 磁盘结构 → 内存容器（bootstrap 与回收站恢复共用同一套归一化）。 */
  _hydrateContainer(c) {
    const tabs = new Map()
    for (const t of c.tabs ?? []) tabs.set(t.id, { id: t.id, url: isBlankTabUrl(t.url) ? START_PAGE_URL : t.url, title: t.title || '', pinned: !!t.pinned, groupId: t.groupId || null, noAutoGroup: !!t.noAutoGroup, noRuleGroup: !!t.noRuleGroup, manualGroup: !!t.manualGroup, zoom: t.zoom || 1, favicon: typeof t.favicon === 'string' ? t.favicon : '' })
    if (!tabs.size) {
      const id = nid('t')
      tabs.set(id, { id, url: DEFAULT_URL, title: '' })
    }
    const groups = new Map()
    for (const g of c.groups ?? []) groups.set(g.id, { id: g.id, name: g.name, color: g.color || '#3b82f6', collapsed: !!g.collapsed, auto: g.auto || null })
    return {
      id: c.id,
      certificateEnc: c.certificateEnc || '',
      sleeping: !!c.sleeping,
      ephemeral: !!c.ephemeral,
      groups,
      name: c.name,
      color: normalizeContainerColor(c.color),
      partition: c.partition || `persist:fxk-${c.id}`,
      proxy: c.proxy || '',
      region: normalizeRegionProfileId(c.region),
      // 旧 containers.json 里的 userAgent 字段在这里被自然忽略（不读进内存 = 不会有人误以为它还在生效）
      tabs,
      activeTabId: tabs.has(c.activeTabId) ? c.activeTabId : [...tabs.keys()][0],
    }
  }

  /** 给还没设主题色的容器分配唯一色（老版本数据升级用）；返回补了几个 */
  assignMissingColors() {
    const used = new Set([...this.items.values()].map((c) => c.color).filter(Boolean))
    let changed = 0
    for (const c of this.items.values()) {
      if (c.color) continue
      const picked = pickFreeColor([...used]) || CONTAINER_COLORS[used.size % CONTAINER_COLORS.length] || CONTAINER_COLORS[0]
      c.color = picked
      used.add(picked)
      changed++
    }
    if (changed) this.save()
    return changed
  }

  bootstrap() {
    const disk = this.readDisk()
    for (const c of disk.containers ?? []) {
      const cc = this._hydrateContainer(c)
      this.items.set(cc.id, cc)
    }
    // 启动时优先恢复非休眠容器：休眠容器不建 webview，选它等于开窗就白屏
    const pickActive = (id) => {
      const hit = id ? this.items.get(id) : null
      if (hit && !hit.sleeping) return hit.id
      const alive = [...this.items.values()].find((x) => !x.sleeping)
      return alive ? alive.id : ([...this.items.keys()][0] ?? null)
    }
    this.activeId = pickActive(disk.activeId)
    // 老数据没设过主题色的容器：启动时按顺序补一个空闲色并存盘。
    // 一个色被两个容器共用就失去区分意义，所以必须保证已占用的不会被再分一次。
    this.assignMissingColors()
    for (const c of this.items.values()) configureSession(c.partition)
    // 启动时把每个容器的独立代理（F3）与地区环境（语言/时区/定位）重新套上：会话级状态重启后不会自己恢复
    for (const c of this.items.values()) {
      this.applyContainerProxy(c)
      this.applyContainerRegion(c)
    }
    if (this.activeId) this._autoGrouped.add(this.activeId)
    // 旧版自动分组迁移成手动规则（只跑一次；全新用户不会多出规则）
    this.migrateGroupRules()
    // 启动即把已知页签都归一次类：用户点开容器就能看到 CRM / Backstages 分类，
    // 不必等他先点一次。人工移出/移入过的页签有标记，不会被抢。
    for (const c of this.items.values()) this.autoGroupContainer(c.id)
    // 注意：不要在这里自动迁移旧 safeStorage 密文 —— safeStorage.decryptString 是同步调用，
    // 钥匙串没授权时系统会弹授权窗口并**阻塞主线程**，表现为 app 起来但网关不通。
    // 迁移改由菜单「迁移钥匙串旧凭据…」手动触发。
  }

  /**
   * 旧 safeStorage 密文 → 本地 l1: 格式（2026-11-05 起）。
   * 解不出来（钥匙串拒绝/已删除）就留着不动，等用户重新填一次证书。
   */
  migrateSecrets() {
    let changed = 0
    for (const c of this.items.values()) {
      const v = c.certificateEnc || ''
      if (!v || isLocal(v) || v.startsWith('plain:')) continue
      const plain = decLegacy(v)
      if (!plain) { console.warn('[cert] 旧密文无法解密，需要重新填写开发者证书：' + c.name); continue }
      c.certificateEnc = encStr(plain)
      changed++
    }
    if (changed) { this.save(); console.log('[cert] 已迁移 ' + changed + ' 个容器的证书到本地加密') }
    return changed
  }

  // 入参里去掉了 userAgent（t44 死字段收口）：UA 只由 container/ua.js 统一决定，
  // 让调用方还能传一个「不会生效的 UA」比直接删掉更容易误导人。
  // ephemeral=true → 一次性临时隔离容器（F2）：内存分区 + 不落盘 + 删除即焚。
  // region → 地区环境预设（如 'us-west'）：原生 Accept-Language + CDP 时区/Locale/定位。
  createContainer({ name, url, proxy, partition, color, ephemeral, region } = {}) {
    const id = nid('c')
    const tid = nid('t')
    const isTemp = !!ephemeral
    const normRegion = normalizeRegionProfileId(region)
    // partition 可外部指定：工作区恢复时要用容器**原来那个**分区，cookie / 登录态才不会丢
    // 临时容器一律用 temp:fxk-<id>（非 persist: 前缀 = 纯内存隔离分区，关闭自动销毁），忽略外部传入的分区
    const part = isTemp
      ? EPHEMERAL_PARTITION_PREFIX + id
      : (String(partition || '').startsWith('persist:') ? String(partition) : `persist:fxk-${id}`)
    // 没指定颜色就自动挑一个空闲色：同一批容器默认就能区分开，不用逐个去设
    const picked = normalizeContainerColor(color) || pickFreeColor([...this.items.values()].map((c) => c.color))
    this.items.set(id, {
      id,
      groups: new Map(),
      name: (name || '').trim() || `账号 ${this.items.size + 1}`,
      color: picked,
      partition: part,
      proxy: (proxy || '').trim(),
      region: normRegion,
      ephemeral: isTemp,
      tabs: new Map([[tid, { id: tid, url: (url || '').trim() || DEFAULT_URL, title: '', pinned: false, groupId: null }]]),
      activeTabId: tid,
    })
    this.activeId = id
    configureSession(part)
    // 容器级代理（F3）与地区环境：建容器时就生效，不必等第一次导航
    this.applyContainerProxy(this.items.get(id))
    this.applyContainerRegion(this.items.get(id))
    this.autoGroupContainer(id)
    this.save(); this.touch()
    return this.publicContainer(this.items.get(id))
  }

  renameContainer(id, name) {
    const c = this.items.get(id)
    if (!c || !name) return false
    c.name = String(name).slice(0, 40)
    this.save(); this.touch(); return true
  }

  /** 设置容器主题色；传空串 = 恢复自动取色 */
  setContainerColor(id, color) {
    const c = this.items.get(id)
    if (!c) return false
    c.color = normalizeContainerColor(color)
    this.save(); this.touch(); return true
  }

  /**
   * 容器级独立代理（F3）。
   * 非空 → setProxy({ proxyRules })：支持 http://127.0.0.1:7890 / socks5://127.0.0.1:1080 / direct://
   * 空串 → setProxy({ mode: 'system' })：恢复跟随系统代理（而不是“关掉代理”后还留着上一条规则）。
   * 失败不抛（代理写错不能连带容器用不了），只留日志。
   */
  applyContainerProxy(c) {
    if (!c || !c.partition) return false
    const rules = String(c.proxy || '').trim()
    try {
      const s = session.fromPartition(c.partition)
      const p = rules ? s.setProxy({ proxyRules: rules }) : s.setProxy({ mode: 'system' })
      if (p && typeof p.catch === 'function') p.catch((e) => console.error('[container] setProxy', c.id, e?.message))
      return true
    } catch (e) {
      console.error('[container] setProxy', c.id, e?.message)
      return false
    }
  }

  /** 改容器代理并立即生效（持久化 + 广播 state） */
  setContainerProxy(id, proxy) {
    const c = this.items.get(id)
    if (!c) return { ok: false, error: 'no such container' }
    c.proxy = String(proxy ?? '').trim()
    this.applyContainerProxy(c)
    this.save(); this.touch()
    return { ok: true, id, proxy: c.proxy }
  }

  /** 将容器的地区环境预设套用到 session（Accept-Language）与所有已打开页签（CDP 时区/Locale/定位）。 */
  applyContainerRegion(c) {
    if (!c || !c.partition) return null
    return applySessionRegion(c.partition, c.region, {
      sessionMod: session,
      webContentsMod: webContents,
      appMod: app,
      applyAcceptLanguages: applySessionAcceptLanguages,
    })
  }

  /** 改容器地区预设并立即生效（持久化 + 广播 state）；传空串 = 恢复跟随系统。 */
  setContainerRegion(id, region) {
    const c = this.items.get(id)
    if (!c) return { ok: false, error: 'no such container' }
    c.region = normalizeRegionProfileId(region)
    this.applyContainerRegion(c)
    this.save(); this.touch()
    return { ok: true, id, region: c.region }
  }

  /**
   * 网址智能路由（F1）：按 settings.containerRoutes 顺序匹配，命中就返回目标容器 id。
   * 跳过 enabled === false 的条目与已被删除的目标容器（否则会路由到空气里）。
   */
  matchContainerRoute(url) {
    const u = String(url || '').toLowerCase()
    if (!u) return null
    const routes = this.readSettings().containerRoutes
    if (!Array.isArray(routes) || !routes.length) return null
    for (const r of routes) {
      if (!r || r.enabled === false) continue
      const cid = String(r.containerId || '').trim()
      if (!cid || !this.items.has(cid)) continue
      const frags = String(r.pattern || '')
        .split(/[,，]/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
      if (!frags.length) continue
      if (frags.some((f) => u.includes(f))) return cid
    }
    return null
  }

  /**
   * 真删除容器：先落一份到回收站（userData/containers-trash/），再清登录凭据与内存。
   * 2026-11-11 两次「容器全没了」都是外部批量调用把容器逐个删光，所以这里加两道闸：
   * ① 10 秒窗口内连删 2 个就拒绝第 3 个（除非显式 force），挡住 agent 的循环删除；
   * ② 删除即进回收站，listTrash / restoreTrash 可恢复，不再依赖 /tmp 里的事故快照。
   */
  removeContainer(id, opts = {}) {
    const c = this.items.get(id)
    if (!c) return { ok: false, error: 'no such container' }
    const now = Date.now()
    this._delTimes = (this._delTimes || []).filter((t) => now - t < 10000)
    if (opts.force !== true && this._delTimes.length >= 2) {
      console.warn('[container] 10 秒内已删 ' + this._delTimes.length + ' 个容器，批量删除被拦下（force=true 可越过）')
      return { ok: false, error: 'bulk-guard', recent: this._delTimes.length }
    }
    this._delTimes.push(now)
    // 一次性临时容器（F2）：不进回收站（恢复出来也没有意义），删完连会话痕迹一起抹掉
    const isTemp = !!c.ephemeral
    const trashed = isTemp ? null : this._pushTrash(c)
    try { this._stopAgentActive?.(id) } catch {}
    for (const t of c.tabs.values()) this.tabWc.delete(t.id)
    try { this.login?.clearContainer?.(id) } catch (e) { console.error('[container] clear credential', e?.message) }
    if (isTemp) this._wipeEphemeralSession(c.partition)
    this.items.delete(id)
    if (this.activeId === id) this.activeId = [...this.items.keys()][0] ?? null
    this.save(); this.touch()
    return { ok: true, trashed }
  }

  /** 清空临时容器分区里的全部痕迹（cookie / localStorage / IndexedDB / 缓存）。失败不阻断删除。 */
  _wipeEphemeralSession(partition) {
    if (!partition) return
    try {
      const s = session.fromPartition(partition)
      const a = s.clearStorageData()
      if (a && typeof a.catch === 'function') a.catch((e) => console.error('[container] clearStorageData', partition, e?.message))
      const b = s.clearCache()
      if (b && typeof b.catch === 'function') b.catch((e) => console.error('[container] clearCache', partition, e?.message))
    } catch (e) {
      console.error('[container] wipe ephemeral', partition, e?.message)
    }
  }

  /**
   * 页签一键去重（F6）：同一容器内 URL 完全一致的非固定页签只留一个。
   * 保留规则：当前激活页签优先，否则保留最早打开的那个；固定页签与起始页不参与。
   * URL 比较用原串（保留完整 path + search + hash，只吃掉尾部空 #），不做宽松归一 ——
   * 纷享这类 SPA 的 hash 路由里，少一段 hash 就是另一个页面，宽松归一会误关用户的页签。
   */
  dedupeTabs(containerId) {
    const c = this.items.get(containerId || this.activeId)
    if (!c) return { ok: false, closed: 0, kept: 0, error: 'no such container' }
    const key = (u) => String(u || '').trim().replace(/#+$/, '')
    const buckets = new Map()
    for (const t of [...c.tabs.values()]) {
      if (t.pinned) continue
      const k = key(t.url)
      // 空白起始页（limestart）与内置 newtab 不参与去重：用户可能有意开多个空白页
      if (!k || isBlankTabUrl(k)) continue
      if (!buckets.has(k)) buckets.set(k, [])
      buckets.get(k).push(t)
    }
    let closed = 0
    for (const group of buckets.values()) {
      if (group.length < 2) continue
      const keep = group.find((t) => t.id === c.activeTabId) || group[0]
      for (const t of group) {
        if (t.id === keep.id) continue
        if (this.closeTab(c.id, t.id)) closed++
      }
    }
    if (closed) { this.save(); this.touch() }
    return { ok: true, closed, kept: c.tabs.size }
  }

  /** 把容器写进回收站（保留最近 50 份）。返回文件路径；失败返回 null，不阻断删除。 */
  _pushTrash(c) {
    try {
      fs.mkdirSync(this.trashDir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const file = path.join(this.trashDir, stamp + '-' + c.id + '.json')
      fs.writeFileSync(file, JSON.stringify({ at: Date.now(), container: this._serializeContainer(c) }, null, 2))
      const all = fs.readdirSync(this.trashDir).filter((x) => x.endsWith('.json')).sort()
      for (const x of all.slice(0, Math.max(0, all.length - 50))) { try { fs.unlinkSync(path.join(this.trashDir, x)) } catch {} }
      return file
    } catch (e) { console.error('[container] 回收站写入失败', e); return null }
  }

  /** 回收站列表（新的在前）：设置面板「最近删除」用。 */
  listTrash() {
    try {
      if (!fs.existsSync(this.trashDir)) return []
      const out = []
      for (const name of fs.readdirSync(this.trashDir).filter((x) => x.endsWith('.json')).sort().reverse()) {
        try {
          const j = JSON.parse(fs.readFileSync(path.join(this.trashDir, name), 'utf8'))
          const c = j?.container
          if (!c?.id) continue
          out.push({ file: name, at: j.at || 0, id: c.id, name: c.name || c.id, tabs: Array.isArray(c.tabs) ? c.tabs.length : 0, groups: Array.isArray(c.groups) ? c.groups.length : 0 })
        } catch {}
      }
      return out.slice(0, 50)
    } catch { return [] }
  }

  /**
   * 移除一条回收站记录（t146）—— 语义：这条记录从此不能再被恢复（站点数据仍在磁盘上，见下面三条理由）。
   *
   * 为什么只 unlink 那一个 json、不去动 Partitions/<partition> 数据目录：
   * ① 回收站 json 只是配置副本（_pushTrash 写的是 _serializeContainer 的结果：名称/颜色/分组/页签/证书密文），
   *    容器的网站数据（Cookie / LocalStorage / IndexedDB）在 <userData>/Partitions/fxk-<id> 里；
   * ② 删容器时那个目录从来没被清理过（removeContainer 只清 credentials.json 里的记住密码），
   *    「删除 → 恢复后登录态完好」正是靠它没被动过；
   * ③ 所以「记录级移除」若连带删目录，就是不可逆地毁掉用户登录态 —— 那是另一种语义，
   *    必须产品拍板（t146 契约硬要求「不要自行决定删」）；本单只做记录级，边界写在报告 §1/§6。
   *
   * 返回 { ok:true, file, id, name } 或 { ok:false, error }；
   * error 是机器码（人话在壳里，见 settings.js purgeReason）：
   *   bad name / not found / not a file / permission / busy / io:<code>
   */
  purgeTrash(file) {
    const raw = String(file || '')
    const name = path.basename(raw)
    // 只接受「回收站目录下的单个 .json」：raw === name 挡掉 ../ 与子目录，
    // 正则挡掉怪字符（真实文件名形如 2026-11-22T12-00-00-000Z-c_ab12cd34.json）。
    // 越界路径一律拒绝并留痕 —— 这条通道能删用户磁盘上的文件，宁可拒绝。
    if (!name || name !== raw || !/^[\w.\-]+\.json$/.test(name)) {
      console.warn('[container] 拒绝移除回收站记录：记录名不合法', raw)
      return { ok: false, error: 'bad name' }
    }
    const full = path.join(this.trashDir, name)
    let st = null
    try { st = fs.statSync(full) } catch (e) {
      if (e && e.code === 'ENOENT') return { ok: false, error: 'not found' }
      if (e && (e.code === 'EACCES' || e.code === 'EPERM')) return { ok: false, error: 'permission' }
      return { ok: false, error: 'io:' + ((e && e.code) || 'stat') }
    }
    if (!st.isFile()) return { ok: false, error: 'not a file' }
    // 内容能解析就把 id/name 回给 UI（提示里要说清删的是哪条）；解析不了也允许删 —— 坏记录本来就恢复不了
    let meta = null
    try { meta = JSON.parse(fs.readFileSync(full, 'utf8'))?.container || null } catch { meta = null }
    try {
      fs.unlinkSync(full)
    } catch (e) {
      const code = (e && e.code) || ''
      if (code === 'ENOENT') return { ok: false, error: 'not found' }
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'EISDIR') return { ok: false, error: 'permission' }
      if (code === 'EBUSY' || code === 'ETXTBSY') return { ok: false, error: 'busy' }
      console.error('[container] 移除回收站记录失败', name, code, e)
      return { ok: false, error: 'io:' + (code || 'unknown') }
    }
    console.log('[container] 移除回收站记录', name, (meta && meta.id) || '')
    return { ok: true, file: name, id: (meta && meta.id) || '', name: (meta && (meta.name || meta.id)) || '' }
  }

  /** 从回收站恢复一个容器。id 撞车时换新 id（页签 id 一并重发），恢复后自动激活。 */
  restoreTrash(file) {
    let j
    try { j = JSON.parse(fs.readFileSync(path.join(this.trashDir, path.basename(String(file || ''))), 'utf8')) } catch { return { ok: false, error: 'no such backup' } }
    const src = j?.container
    if (!src?.id) return { ok: false, error: 'bad backup' }
    let id = src.id
    let name = src.name
    let tabs = Array.isArray(src.tabs) ? src.tabs : []
    if (this.items.has(id)) {
      id = nid('c')
      name = (String(src.name || id) + '（恢复）').slice(0, 40)
      const remap = new Map()
      tabs = tabs.map((t) => { const tid = nid('t'); remap.set(t.id, tid); return { ...t, id: tid } })
      if (remap.has(src.activeTabId)) src.activeTabId = remap.get(src.activeTabId)
    }
    const c = this._hydrateContainer({ ...src, id, name, tabs })
    this.items.set(id, c)
    configureSession(c.partition)
    this.applyContainerProxy(c)
    this.applyContainerRegion(c)
    this.activeId = id
    this.save(); this.touch()
    return { ok: true, id, name, tabs: c.tabs.size }
  }

  /**
   * 休眠 / 唤醒容器。
   * 休眠 = 右键「关闭容器」：保留页签、登录态（partition 持久化 cookie）、证书与登录记录，
   * 只是不再为它创建 <webview>（一个 webview = 一个渲染进程），窗口重开也不会自动加载。
   * 真删除走 removeContainer（会 clear 登录凭据），两者必须严格区分。
   */
  setSleeping(id, on) {
    const c = this.items.get(id)
    if (!c) return { ok: false, error: 'no such container' }
    const next = !!on
    // Agent 正在操作时不许休眠：webview 一销毁，正在跑的自动化就断在半路
    if (next && this.agentActiveOf(id)) return { ok: false, error: 'agent-busy' }
    if (!!c.sleeping === next) return { ok: true, sleeping: next, activeId: this.activeId }
    c.sleeping = next
    if (next) {
      for (const t of c.tabs.values()) this.tabWc.delete(t.id)
      // 正在看的容器被休眠：切到任意一个还在用的容器
      if (this.activeId === id) {
        const other = [...this.items.values()].find((x) => x.id !== id && !x.sleeping)
        if (other) this.activeId = other.id
      }
    } else {
      // 唤醒即激活（用户从「已隐藏」里点它，就是要用它）
      this.activeId = id
      if (!this._autoGrouped.has(id)) { this._autoGrouped.add(id); this.autoGroupContainer(id) }
    }
    this.save(); this.touch()
    return { ok: true, sleeping: next, activeId: this.activeId }
  }

  activateContainer(id, opts = {}) {
    const c0 = this.items.get(id)
    if (!c0) return false
    // 休眠容器被激活（点容器栏、Agent 调用、工作区恢复）一律先唤醒，否则没有 webview 可显示
    if (c0.sleeping) { c0.sleeping = false }
    // 独立窗口里点容器栏只唤自己，不能把主窗口的「当前容器」改成它
    if (!opts.keepActive) this.activeId = id
    if (!this._autoGrouped.has(id)) { this._autoGrouped.add(id); this.autoGroupContainer(id) }
    this.save(); this.touch(); return true
  }

  // ---------- 设置 ----------
  readSettings() {
    if (this._settings) return { ...this._settings }
    let disk = {}
    try { disk = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')) || {} } catch {}
    // scope 是对象，浅合并会用整块替换掉默认值，这里单独深合一次
    this._settings = {
      ...DEFAULT_SETTINGS,
      ...disk,
      scope: { ...DEFAULT_SETTINGS.scope, ...((disk && disk.scope) || {}) },
    }
    return { ...this._settings }
  }

  /**
   * 休眠重载映射：url 命中某条 match 片段就返回映射地址（否则空串）。
   * 渲染层重建 webview、主进程刷新/崩溃自愈/唤醒救白屏都走这里，保证「重载」语义一致。
   */
  reviveUrlFor(url) {
    if (!url || typeof url !== 'string') return ''
    const maps = this.readSettings().reviveMap
    if (!Array.isArray(maps)) return ''
    for (const it of maps) {
      if (!it || !it.match || !it.url) continue
      if (url.includes(it.match)) return it.url
    }
    return ''
  }

  patchSettings(patch = {}) {
    const next = { ...this.readSettings() }
    const prevAutoGroup = next.autoGroup
    const prevForce = next.forceGroup
    const prevSort = next.autoSort
    if ("autoGroup" in patch) next.autoGroup = !!patch.autoGroup
    // 关闭自动分组时子项（强制归组 / 分组自动排序）一并关闭（旧字段兼容用）
    if ("autoGroup" in patch && !next.autoGroup) {
      if (!("forceGroup" in patch)) next.forceGroup = false
      if (!("autoSort" in patch)) next.autoSort = false
    }
    if ("forceGroup" in patch) next.forceGroup = !!patch.forceGroup
    if ("autoSort" in patch) next.autoSort = !!patch.autoSort
    if ("maxLiveViews" in patch) next.maxLiveViews = Math.max(2, Math.min(30, Math.round(Number(patch.maxLiveViews) || DEFAULT_SETTINGS.maxLiveViews)))
    if ("liteMode" in patch) next.liteMode = !!patch.liteMode
    if ("keepAlive" in patch) {
      const ka = String(patch.keepAlive || '')
      next.keepAlive = ka === 'all' || ka === 'memory' ? ka : 'smart'
    }
    // 省内存模式先钉住最近点击的页签数；智能保活的内存上限（GB）
    if ("keepRecentTabs" in patch) next.keepRecentTabs = Math.max(2, Math.min(30, Math.round(Number(patch.keepRecentTabs) || DEFAULT_SETTINGS.keepRecentTabs)))
    if ("memCeilingGB" in patch) next.memCeilingGB = Math.max(1, Math.min(32, Number(patch.memCeilingGB) || DEFAULT_SETTINGS.memCeilingGB))
    if ("editorFind" in patch) next.editorFind = patch.editorFind === "app" ? "app" : "editor"
    if ("customSearchEngines" in patch) {
      next.customSearchEngines = normalizeCustomSearchEngines(patch.customSearchEngines)
    } else if (!Array.isArray(next.customSearchEngines)) {
      next.customSearchEngines = []
    }
    if ("searchEngine" in patch || "customSearchEngines" in patch) {
      const allEngines = getAllSearchEngines(next.customSearchEngines)
      const cand = String(("searchEngine" in patch ? patch.searchEngine : next.searchEngine) || '').trim()
      next.searchEngine = allEngines.some((e) => e.id === cand) ? cand : DEFAULT_SEARCH_ENGINE_ID
    }
    if ("rememberPasswords" in patch) next.rememberPasswords = !!patch.rememberPasswords
    if ("autoLogin" in patch) next.autoLogin = !!patch.autoLogin
    if ("loginSuggest" in patch) next.loginSuggest = !!patch.loginSuggest
    if ("agentBadgeStyle" in patch) {
      // 效果只保留 combo 一种（旧客户端可能传 pulse 等历史值，一律回落）
      next.agentBadgeStyle = "combo"
    }
    if ("silentAgent" in patch) next.silentAgent = !!patch.silentAgent
    if ("scope" in patch) {
      const sc = patch.scope || {}
      const one = (v, d) => (v === 'container' || v === 'global' ? v : d)
      const cur = next.scope || DEFAULT_SETTINGS.scope
      next.scope = {
        favorites: one(sc.favorites, cur.favorites),
        history: one(sc.history, cur.history),
        downloads: one(sc.downloads, cur.downloads),
      }
    }
    if ("reviveMap" in patch) next.reviveMap = normalizeReviveMap(patch.reviveMap)
    // 网址智能路由（F1）：pattern / containerId 缺一不可，其余条目直接丢弃
    if ("containerRoutes" in patch) next.containerRoutes = normalizeContainerRoutes(patch.containerRoutes)
    if ("reviveOnOpen" in patch) next.reviveOnOpen = patch.reviveOnOpen !== false
    if ("warmTabs" in patch) next.warmTabs = patch.warmTabs !== false
    if ("mediaPauseOnHide" in patch) next.mediaPauseOnHide = patch.mediaPauseOnHide !== false
    if ("themeMode" in patch) next.themeMode = patch.themeMode === "dark" ? "dark" : "light"
    if ("themeAccent" in patch && typeof patch.themeAccent === "string") next.themeAccent = patch.themeAccent.slice(0, 24) || "edge"
    if ("showFavBar" in patch) next.showFavBar = !!patch.showFavBar
    if ("stripTitleBadge" in patch) next.stripTitleBadge = !!patch.stripTitleBadge
    if ("googleAuthFirefoxUa" in patch) next.googleAuthFirefoxUa = !!patch.googleAuthFirefoxUa
    if ("clickRipple" in patch) next.clickRipple = patch.clickRipple !== false
    if ("agentPageCursor" in patch) next.agentPageCursor = patch.agentPageCursor !== false
    if ("idleMinutes" in patch) next.idleMinutes = Math.max(1, Math.min(600, Math.round(Number(patch.idleMinutes) || DEFAULT_SETTINGS.idleMinutes)))
    // 后台页签停放多久后冻结（0.5.52 起）：3 秒下限防止把阈值调到「等于没冻」，600 秒上限防止形同虚设
    if ("parkFreezeSeconds" in patch) next.parkFreezeSeconds = Math.max(3, Math.min(600, Math.round(Number(patch.parkFreezeSeconds) || DEFAULT_SETTINGS.parkFreezeSeconds)))
    const rulesChanged = "groupRules" in patch
    if (rulesChanged) next.groupRules = normalizeGroupRules(patch.groupRules)
    const modeChanged = "groupMode" in patch
    if (modeChanged) next.groupMode = patch.groupMode === "manual" ? "manual" : "auto"
    this._settings = next
    try {
      fs.mkdirSync(path.dirname(this.settingsFile), { recursive: true })
      fs.writeFileSync(this.settingsFile, JSON.stringify(next, null, 2))
    } catch (e) { console.error("[settings]", e?.message) }
    this.power?.setIdleMs?.(next.idleMinutes * 60 * 1000)
    this.power?.setParkFreezeMs?.(next.parkFreezeSeconds * 1000)

    // 分组规则 / 分组模式变了：清掉失效的规则绑定，再按新规则重判所有容器的页签归属
    if (rulesChanged || modeChanged) {
      const ids = new Set(next.groupRules.map((r) => r.id))
      const names = new Set(next.groupRules.map((r) => r.name))
      for (const c of this.items.values()) {
        for (const g of c.groups.values()) {
          if (g.ruleId && !ids.has(g.ruleId) && !names.has(g.name)) { delete g.ruleId; delete g.auto }
        }
        // 切到「自动分组」或改了规则时强制重判（历史「人工拖出」标记一律清掉）；
        // 手动模式下 applyGroupRules 自身直接返回，不受影响
        this.applyGroupRulesAll(c.id, { force: next.groupMode !== "manual" })
        this._reorderAutoGroups(c, true)
      }
      this.save()
    }

    if (prevAutoGroup !== next.autoGroup) {
      this._autoGrouped.clear()
      if (next.autoGroup) for (const c of this.items.values()) this.autoGroupContainer(c.id)
    }
    if (next.autoGroup && (prevForce !== next.forceGroup || prevSort !== next.autoSort)) {
      if (next.forceGroup) for (const c of this.items.values()) this.autoGroupContainer(c.id)
      for (const c of this.items.values()) this._reorderAutoGroups(c)
    }
    this.touch()
    return { ...next }
  }

  setViewRect(tabId, rect) { this.viewRects.set(tabId, rect) }

  /** 兼容旧调用名：设置更新统一走 patchSettings（归一化 + 落盘 + 广播都在里面） */
  updateSettings(patch = {}) { return this.patchSettings(patch) }

  /** 顶部容器长按拖动排序：按传入的 id 顺序重排（缺失的补末尾）。 */
  reorderContainers(ids) {
    if (!Array.isArray(ids)) return false
    const next = new Map()
    for (const id of ids) {
      const c = this.items.get(id)
      if (c) next.set(id, c)
    }
    for (const [k, v] of this.items) if (!next.has(k)) next.set(k, v)
    if (next.size !== this.items.size) return false
    this.items = next
    this.save(); this.touch(); return true
  }

  publicContainer(c) {
    const tabs = [...c.tabs.values()].map((t) => this.publicTab(t))
    const active = c.tabs.get(c.activeTabId)
    return {
      id: c.id,
      name: c.name,
      color: c.color || '',
      partition: c.partition,
      proxy: c.proxy,
      region: c.region || '',
      tabs,
      activeTabId: c.activeTabId,
      groups: [...c.groups.values()],
      sleeping: !!c.sleeping,
      ephemeral: !!c.ephemeral,
      hasCertificate: !!c.certificateEnc,
      hasLogin: !!this.login?.containerCredential?.(c.id)?.entry,
      title: active?.title || '',
      url: active?.url || '',
      state: active?.title ? 'online' : 'idle',
      active: c.id === this.activeId,
    }
  }

  layoutDebug() {
    return {
      // mode 读实时值（X08）：这里原先是硬编码 'webview'，而默认路径其实是原生 WebContentsView，
      // 验证脚本照它判断模式会一路误判（把 overlay 浮层当成「webview 回退」而放过/误判遮挡）。
      // 与 index.js:721 isLegacyWebviewMode() 同一判据，保持唯一来源。
      mode: String(process.env.FXK_VIEWS || '').toLowerCase() === 'webview' ? 'webview' : 'views',
      activeId: this.activeId,
      containers: this.list(),
      registeredWc: [...this.tabWc.entries()].map(([tab, wc]) => ({ tab, webContentsId: wc })),
    }
  }

  resetLayout() { this.touch() }

  list() { return [...this.items.values()].map((c) => this.publicContainer(c)) }
  get(id) { return this.items.get(id) || null }
  /**
   * 起始页 URL：空白输入（''/about:blank/内置 newtab.html 等）统一换成固定的 limestart 起始页。
   * 2026-12-02 鱼仔定：起始页整体替换为 https://www.limestart.cn/，内置 newtab.html 只留作内部兜底页。
   */
  resolveNewTabUrl(url) {
    return resolveStartPageUrl(url)
  }

  /** 快照当前「容器 + 分组 + 页签」布局 → 工作区 */
  workspaceSnapshot() {
    const containers = []
    let activeIndex = 0
    let i = 0
    for (const c of this.items.values()) {
      if (c.id === this.activeId) activeIndex = i
      i++
      const tabs = [...c.tabs.values()]
      containers.push({
        name: c.name,
        partition: c.partition,
        sleeping: !!c.sleeping,
        proxy: c.proxy || '',
        groups: [...c.groups.values()].map((g) => ({ id: g.id, name: g.name, color: g.color, collapsed: !!g.collapsed })),
        tabs: tabs.map((t) => ({ url: t.url, title: t.title || '', pinned: !!t.pinned, groupId: t.groupId || null })),
        activeTabIndex: Math.max(0, tabs.findIndex((t) => t.id === c.activeTabId)),
      })
    }
    return { containers, activeIndex, savedAt: Date.now() }
  }

  /**
   * 按工作区快照重建布局。
   * 容器匹配顺序：同名同分区 → 同分区 → 同名 → 都没有则按原 partition 新建（登录态不丢）。
   * 期间抑制「按网址规则自动归组」，否则恢复出来的分组会被规则打乱。
   */
  applyWorkspaceSnapshot(snap) {
    const spec = (snap && snap.containers) || []
    if (!spec.length) return { ok: false, error: 'empty workspace' }
    const prev = [...this.items.values()]
    const used = new Set()
    const created = []
    let tabCount = 0
    this._suppressAutoGroup = true
    // 工作区恢复会一次建几十个页签：这时不预热（否则一启动就排队起十几个渲染进程）
    this._suppressWarm = true
    try {
      for (const sp of spec) {
        let c =
          prev.find((x) => !used.has(x.id) && x.partition === sp.partition && x.name === sp.name) ||
          prev.find((x) => !used.has(x.id) && x.partition === sp.partition) ||
          prev.find((x) => !used.has(x.id) && x.name === sp.name)
        if (!c) {
          // 旧工作区快照里可能还带 userAgent 字段，这里不再透传（见 createContainer 注释）
          const pub = this.createContainer({ name: sp.name, url: DEFAULT_URL, proxy: sp.proxy, partition: sp.partition, region: sp.region })
          c = this.items.get(pub.id)
          if (c) created.push(c.name)
        }
        if (!c) continue
        // 工作区里存过的休眠状态照原样恢复（休眠容器只重建页签数据，不建 webview）
        c.sleeping = !!sp.sleeping
        used.add(c.id)
        this.closeAllTabsOf(c.id, { keepPlaceholder: false })
        const gmap = new Map()
        for (const g of sp.groups || []) {
          const ng = this.createGroup(c.id, g.name, null, g.color)
          if (!ng || !ng.id) continue
          gmap.set(g.id, ng.id)
          if (g.collapsed) this.toggleGroup(c.id, ng.id)
        }
        const tabIds = []
        for (const t of sp.tabs || []) {
          const nt = this.createTab(c.id, t.url, { background: true })
          if (!nt) continue
          tabIds.push(nt.id)
          tabCount++
          if (t.title) {
            const found = this.findTab(nt.id)
            if (found) found.tab.title = t.title
          }
          if (t.pinned) this.togglePin(c.id, nt.id)
          else if (t.groupId && gmap.has(t.groupId)) this.moveTabToGroup(c.id, nt.id, gmap.get(t.groupId))
        }
        if (!tabIds.length) {
          // 快照里该容器没有页签：补一个起始页，避免空容器
          const ph = this.createTab(c.id, DEFAULT_URL, { background: true })
          if (ph) tabIds.push(ph.id)
        }
        const ai = Math.max(0, Math.min(tabIds.length - 1, Number(sp.activeTabIndex) || 0))
        if (tabIds[ai]) this.activateTab(c.id, tabIds[ai])
      }
      const list = [...this.items.values()]
      const target = list[Math.max(0, Math.min(list.length - 1, Number(snap.activeIndex) || 0))]
      if (target) this.activeId = target.id
    } finally {
      this._suppressAutoGroup = false
      this._suppressWarm = false
    }
    this.save(); this.touch()
    return { ok: true, containers: spec.length, tabs: tabCount, created }
  }

  snapshotState() { return { activeId: this.activeId, containers: this.list() } }
}

// Agent 活动标记：方法体在 container/agent-activity.js，注入原型保持 this 语义。
Object.assign(ContainerManager.prototype, agentActivity)

// webviewRegistry：方法体在 container/webviews.js，注入原型保持 this 语义。
Object.assign(ContainerManager.prototype, webviewRegistry)

// groupOps：方法体在 container/groups.js，注入原型保持 this 语义。
Object.assign(ContainerManager.prototype, groupOps)

// tabOps：方法体在 container/tabs.js，注入原型保持 this 语义。
Object.assign(ContainerManager.prototype, tabOps)
