/**
 * 页面承载层（WebContentsView host）—— 阶段 1：主窗口；阶段 2：多宿主窗口（拖出/收回零重载）。
 *
 * 背景：以前每个页签是渲染层里的一个 <webview> 元素。webview 的 guest 绑在宿主窗口的
 * 合成树上，跨窗口搬不了，所以「把容器拖成独立窗口」只能重建页面（抖音从头播、表单全丢）。
 * 现在改成主进程持有 WebContentsView：页面属于主进程，窗口只是它的摆放容器。
 * 拖出 = 把同一个 view 从主窗口 contentView 摘下来挂到独立窗口 contentView（removeChildView +
 * addChildView），全程不碰 loadURL/reload —— 滚动位置、播放进度、表单内容原样保留。
 * 收回 = 反向搬回来。窗口关了但视图还活着，所以「关窗口」不等于「页面没了」。
 *
 * 本文件只做「承载」：建 / 销 / 显隐 / 摆放 / 搬窗口 / 事件广播。
 * 业务能力（缩放、快捷键、右键菜单、崩溃自愈、注入…）全部在 index.js 的
 * attachGuestHandlers(wc, tabId) 里，通过 setAttachHandlers 注入，两条路径共用一份。
 *
 * 硬约束：partition 必须来自容器（persist:...），每个容器一份，绝不共用 session，
 * 否则不同账套/登录态会串。搬窗口只搬 view，webPreferences/partition 跟着 wc 走，天然不变。
 */
import { WebContentsView, BrowserWindow, nativeTheme } from 'electron'
import { isInternalErrorUrl, extractErrorTargetUrl } from '../shared/url-input.js'

/** tabId -> entry { tabId, containerId, partition, view, wc, hostWin, rect, visible, url } */
const entries = new Map()
/** 主窗口（阶段 1 的唯一承载者；阶段 2 里独立窗口也登记进 hostWindows） */
let win = null
/** 宿主窗口登记表：win.id -> { win, kind: 'main' | 'detached', containerId } */
const hostWindows = new Map()
/** 每个壳自己的浮层让位状态：win.id -> true 表示这个窗口的视图被自己的浮层挡住了 */
const overlayHidden = new Map()
/** 最近 30 次浮层让位调用（排查「IPC 没到 / 到了没生效」用） */
const overlayLog = []
/** 业务能力注入函数：(wc, tabId) => void */
let attachHandlers = null
/** 调试日志开关：FXK_VIEWS_DEBUG=1 */
const DEBUG = String(process.env.FXK_VIEWS_DEBUG || '') === '1'
const log = (...a) => { if (DEBUG) console.log('[view-host]', ...a) }

function alive (w) {
  try { return !!w && !w.isDestroyed() } catch { return false }
}

/** 当前主窗口（没了就返回 null，别对已销毁窗口操作） */
function mainWin () {
  return alive(win) ? win : null
}

/** 某个 entry 现在挂在哪个窗口上（找不到宿主时退回主窗口） */
function hostOf (entry) {
  if (entry && alive(entry.hostWin)) return entry.hostWin
  return mainWin()
}

// ---------------- 视图底色（深色主题首帧不闪白） ----------------
/**
 * 壳底色缓存：win.id -> '#rrggbb'。
 * 新视图建出来、页面还没出第一帧的那一下，露出来的是视图自己的背景色。以前硬编码
 * #ffffff，深色主题下新建页签就是一个白闪。这里在窗口登记时问一次壳（viewport / stage /
 * body 的 computed background-color）并缓存，之后新建视图跟着壳走；问不到就按系统深浅色
 * 兜底（nativeTheme），仍旧不写死白色。
 */
const shellBg = new Map()

function parseColor (c) {
  const s = String(c || '').trim().toLowerCase()
  if (!s || s === 'transparent') return null
  let m = /^#([0-9a-f]{3})$/.exec(s)
  if (m) return '#' + m[1].split('').map((x) => x + x).join('')
  m = /^#([0-9a-f]{6})$/.exec(s)
  if (m) return '#' + m[1]
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(s)
  if (m) {
    if (m[4] !== undefined && Number(m[4]) === 0) return null
    const hex = [m[1], m[2], m[3]].map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0')).join('')
    return '#' + hex
  }
  return null
}

const SHELL_BG_PROBE = `(() => {
  const pick = (n) => { try { return getComputedStyle(n).backgroundColor } catch { return '' } }
  for (const id of ['viewport', 'stage', 'app', 'main']) {
    const n = document.getElementById(id)
    if (!n) continue
    const c = pick(n)
    if (c && c !== 'rgba(0, 0, 0, 0)') return c
  }
  return pick(document.body) || pick(document.documentElement) || ''
})()`

function probeShellBackground (w) {
  if (!alive(w) || !alive(w.webContents)) return
  // 壳还在加载时 body / 主题 class 都没就绪，探到的多半是默认白：跳过，等 did-finish-load
  try { if (w.webContents.isLoading()) return } catch {}
  const apply = (c) => { const hex = parseColor(c); if (hex) shellBg.set(w.id, hex) }
  try {
    const p = w.webContents.executeJavaScript(SHELL_BG_PROBE, true)
    if (p && typeof p.then === 'function') p.then(apply).catch(() => {})
    else apply(p)
  } catch {}
}

/** 新视图的底色：壳上报值 > 浅/深色柔和默认（防止空页签发黑或深色闪白） */
function resolveBackground (w) {
  const cached = w && shellBg.get(w.id)
  if (cached) return cached
  try { if (nativeTheme && nativeTheme.shouldUseDarkColors) return '#1c222a' } catch {}
  return '#ffffff'
}

/**
 * 主进程 → 壳的事件通道。发给「这个视图当前所属窗口」的壳：
 * 拖出后事件要进独立窗口的壳，主窗口那边的占位早就放手了。
 */
function emit (tabId, type, payload) {
  const w = hostOf(entries.get(tabId))
  if (!w) return
  try {
    if (alive(w.webContents)) w.webContents.send('fxk:view:event', { tabId, type, payload: payload || {} })
  } catch {}
}

/** 归一化 partition：保留合法的 persist:（持久化）与 temp:（临时内存隔离）分区，缺省按容器 id 兜底 */
export function normalizePartition (partition, containerId) {
  const p = String(partition || '')
  if (p.startsWith('persist:') || p.startsWith('temp:')) return p
  return 'persist:fxk-' + containerId
}

export function setAttachHandlers (fn) { attachHandlers = typeof fn === 'function' ? fn : null }

/** 登记一个宿主窗口（主窗口 / 独立窗口），并挂上尺寸变化与关闭处理（幂等） */
export function registerHostWindow (w, meta) {
  if (!alive(w)) return null
  const kind = (meta && meta.kind) || 'detached'
  hostWindows.set(w.id, { win: w, kind, containerId: (meta && meta.containerId) || null })
  const relayoutSoon = () => setTimeout(() => relayout(w), 0)
  if (!w.__fxkViewHostHooked) {
    w.__fxkViewHostHooked = true
    w.on('resize', relayoutSoon)
    w.on('enter-full-screen', relayoutSoon)
    w.on('leave-full-screen', relayoutSoon)
    w.on('maximize', relayoutSoon)
    w.on('unmaximize', relayoutSoon)
    w.on('restore', relayoutSoon)
    w.on('closed', () => onHostClosed(w))
    // 壳的主题可能在加载完成后才写好（body class / CSS 变量）：加载完再探，稍等一拍再兜一次
    try {
      w.webContents.on('did-finish-load', () => {
        probeShellBackground(w)
        setTimeout(() => probeShellBackground(w), 400)
      })
    } catch {}
    // 切主题通常在窗口交互之后：拿到焦点时顺手校正一次底色缓存
    w.on('focus', () => probeShellBackground(w))
    probeShellBackground(w)
  }
  return w
}

/**
 * 原生视图叠放顺序：全仓唯一入口（审计 A11 / 规则 R7「同层靠登记位次，不靠谁先 addChildView」）。
 *
 * 为什么要有这一层：
 *   窗口里同时叠着三类原生 WebContentsView —— 页面（view-host 自己管）、右侧栏壳+站点
 *   （sidebar.js）。它们各自在自己的模块里调
 *   contentView.addChildView() 把自己提到最上面，于是「谁最后动谁在上面」变成了隐式契约：
 *   新建一个页面视图就会把侧栏盖死，浮层关掉后侧栏可能再也抬不回来。三处各写一份顺序逻辑，
 *   必然有一处忘了改（audit A11）。
 *
 * 现在的规则：
 *   ● 顺序只在本文件这张 LAYER_ORDER 表里写一次，自底向上；
 *   ● 侧栏与浮层不再自己算顺序，只 registerLayer() 报告「我的视图是哪几个」；
 *   ● 任何需要「重新摆一遍」的时机（新建视图、页面挂载、浮层开/关、侧栏展开/收起）
 *     都调 applyViewOrder(win)，整体重放，而不是各自 addChildView 抢位置。
 *
 * 注意 contentView.addChildView(view) 对已存在的子视图语义是「移动到最后（=置顶）」，
 * 所以重放不需要先 removeChildView，也就不会因为摘挂视图让合成器重建 surface 而闪一帧。
 */
const LAYER_ORDER = ['page', 'sidebarShell', 'sidebarSite', 'overlay']
/** name -> (win) => View | View[] | null */
const layerProviders = new Map()

/**
 * 登记某一层的视图来源。返回注销函数（窗口销毁时调用，避免 provider 持有已死视图）。
 * provider 必须能容忍「这一层当前不存在」（返回 null）。
 */
export function registerLayer (name, fn) {
  if (!name || typeof fn !== 'function') return () => {}
  layerProviders.set(name, fn)
  return () => { if (layerProviders.get(name) === fn) layerProviders.delete(name) }
}

function layerViews (name, w) {
  if (name === 'page') {
    // 页面永远在最底：这个窗口上所有活着的页面视图，按 entries 登记顺序排（不按 DOM、不按创建时间猜）
    const out = []
    for (const e of entries.values()) {
      if (hostOf(e) !== w) continue
      if (!e.view) continue
      try { if (e.view.isDestroyed && e.view.isDestroyed()) continue } catch { continue }
      out.push(e.view)
    }
    return out
  }
  const fn = layerProviders.get(name)
  if (!fn) return []
  let r = null
  try { r = fn(w) } catch (e) { console.error('[view-host] layer provider failed', name, e?.message); return [] }
  const arr = Array.isArray(r) ? r : (r ? [r] : [])
  return arr.filter((v) => {
    if (!v) return false
    try { return !(v.isDestroyed && v.isDestroyed()) } catch { return true }
  })
}

/** 按 LAYER_ORDER 整体重放这个窗口的原生视图顺序（自底向上）。返回是否动过视图。 */
export function applyViewOrder (targetWin) {
  const w = targetWin || mainWin()
  if (!alive(w)) return false
  const cv = w.contentView
  let n = 0
  for (const name of LAYER_ORDER) {
    for (const v of layerViews(name, w)) {
      try { cv.addChildView(v); n++ } catch (e) { console.error('[view-host] applyViewOrder addChildView failed', name, e?.message) }
    }
  }
  return n > 0
}

/** 绑定主窗口 */
// 页面视图每被挂到某个窗口一次就要通知一次：右侧栏是两个叠在最上面的视图，
// 新页面视图 addChildView 会插到它们上面把侧栏盖死，所以每次挂载后要重新置顶
// （现在由 applyViewOrder 统一重放，afterAttach 只是保留给老调用方的轻量钩子）。
let afterAttach = null
export function setAfterAttach (fn) { afterAttach = typeof fn === 'function' ? fn : null }
function notifyAttached (win) {
  if (!win) return
  // 新挂上的页面视图一定在最底，其余层（侧栏、浮层）整体重放一遍顺序（审计 A11）
  try { applyViewOrder(win) } catch (e) { console.error('[view-host] applyViewOrder failed', e?.message) }
  if (!afterAttach) return
  try { afterAttach(win) } catch (e) { console.error('[view-host] afterAttach failed', e?.message) }
}

export function setWindow (w) {
  win = w || null
  if (!alive(win)) return
  registerHostWindow(win, { kind: 'main' })
}

export function getWindow () { return mainWin() }

/** 宿主窗口被关：主窗口关 = 程序退出，视图全销毁；独立窗口关 = 视图搬回主窗口（页面不重载） */
function onHostClosed (w) {
  const meta = hostWindows.get(w.id)
  hostWindows.delete(w.id)
  overlayHidden.delete(w.id)
  if (!meta) return
  if (meta.kind === 'main') {
    // 主窗口没了：视图跟着一起收掉，别留下孤儿渲染进程
    for (const e of [...entries.values()]) destroyEntry(e, { quiet: true })
    return
  }
  // 独立窗口没了：窗上的视图搬回主窗口，等主窗口壳重新上报 rect/显隐再显示
  const mw = mainWin()
  if (mw) {
    for (const e of [...entries.values()]) {
      if (e.hostWin !== w) continue
      moveEntry(e, mw)
    }
    log('host closed, reattached to main', meta.containerId)
  } else {
    for (const e of [...entries.values()]) {
      if (e.hostWin === w) destroyEntry(e, { quiet: true })
    }
  }
}

export function get (tabId) { return entries.get(tabId) || null }

export function webContentsIdOf (tabId) {
  const e = entries.get(tabId)
  if (!e) return null
  try { return e.wc.isDestroyed() ? null : e.wc.id } catch { return null }
}

export function has (tabId) {
  const e = entries.get(tabId)
  return !!(e && !e.wc.isDestroyed())
}

export function list () { return [...entries.values()] }

/** 视图当前挂在哪个窗口（找不到返回 null） */
export function hostWindowOf (tabId) {
  const e = entries.get(tabId)
  return e ? hostOf(e) : null
}

/** 某个容器是否正在独立窗口里 */
export function windowOfContainer (containerId) {
  for (const meta of hostWindows.values()) {
    if (meta.kind === 'detached' && meta.containerId === containerId) return meta.win
  }
  return null
}

/**
 * 建一个页面视图。
 * @param {{tabId:string, containerId:string, partition:string, url?:string,
 *          preloadPath?:string, zoom?:number, hostWin?:object}} opts
 */
export function createView (opts) {
  const tabId = opts && opts.tabId
  if (!tabId) return null
  const exist = entries.get(tabId)
  if (exist) {
    try {
      if (!exist.wc.isDestroyed()) {
        // 已经活着（切页签/独立窗口壳重建占位）：直接复用，绝不重新加载
        log('reuse', tabId)
        return info(exist)
      }
    } catch {}
    destroyEntry(exist)
  }
  const w = (opts && alive(opts.hostWin)) ? opts.hostWin : mainWin()
  if (!w) { console.warn('[view-host] createView: 没有可用窗口', tabId); return null }

  const partition = normalizePartition(opts.partition, opts.containerId)
  const view = new WebContentsView({
    webPreferences: {
      // 每个容器一份 partition —— 登录态/账套隔离的根基，绝不能省
      partition,
      preload: opts.preloadPath || undefined,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      // 后台页签也要继续跑（抖音/音乐类页面切走不暂停渲染）
      backgroundThrottling: false,
    },
  })
  const wc = view.webContents
  const entry = {
    tabId,
    containerId: opts.containerId || null,
    partition,
    view,
    wc,
    hostWin: w,
    rect: null,
    borderRadius: Number.isFinite(opts.borderRadius) ? Math.max(0, Math.round(opts.borderRadius)) : 10,
    visible: false,
    url: opts.url || 'about:blank',
    createdAt: Date.now(),
  }
  entries.set(tabId, entry)

  try {
    // 底色：页面还没出帧时别露出窗口背景。跟着壳的底色走（深色主题下白闪的来源就在这里），
    // 壳底色还没探到就按系统深浅色兜底 —— 绝不硬编码 #ffffff。
    try {
      const bg = parseColor(opts.backgroundColor) || resolveBackground(w)
      view.setBackgroundColor(bg)
      log('bg', tabId, bg)
    } catch {}
    // Electron 44 原生圆角裁剪：让真实网页视口自带 Edge 同款圆角画布
    try {
      if (typeof view.setBorderRadius === 'function' && entry.borderRadius > 0) {
        view.setBorderRadius(entry.borderRadius)
      }
    } catch {}
    w.contentView.addChildView(view)
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    // 新建即停放：等壳 layoutViews 上报 rect / 显隐
    view.setVisible(false)
  } catch (e) { console.error('[view-host] addChildView failed', e?.message) }

  notifyAttached(w)
  installEvents(entry)

  // 业务能力（缩放/快捷键/历史/右键菜单/崩溃自愈/window.open 策略）—— 与旧 webview 路径同一份
  try { attachHandlers?.(wc, tabId) } catch (e) { console.error('[view-host] attachHandlers failed', e?.message) }
  try {
    const z = opts.zoom
    if (z && z !== 1) wc.setZoomFactor(z)
  } catch {}

  log('create', tabId, partition, 'win=' + w.id)
  loadEntry(entry, opts.url)
  return info(entry)
}

function info (entry) {
  let webContentsId = null
  try { webContentsId = entry.wc.isDestroyed() ? null : entry.wc.id } catch {}
  return { tabId: entry.tabId, containerId: entry.containerId, partition: entry.partition, webContentsId, windowId: hostOf(entry)?.id ?? null }
}

/** 把 wc 的事件转成壳能用的「假 webview 事件」 */
function installEvents (entry) {
  const { wc, tabId } = entry
  const on = (name, fn) => { try { wc.on(name, fn) } catch {} }

  on('did-start-loading', () => emit(tabId, 'did-start-loading', {}))
  on('did-stop-loading', () => emit(tabId, 'did-stop-loading', {}))
  on('dom-ready', () => emit(tabId, 'dom-ready', {}))
  on('did-finish-load', () => emit(tabId, 'did-finish-load', {}))
  on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (isMainFrame === false) return
    emit(tabId, 'did-fail-load', { errorCode: code, errorDescription: desc, validatedURL: url })
  })
  on('page-title-updated', (_e, title) => emit(tabId, 'page-title-updated', { title }))
  on('page-favicon-updated', (_e, favicons) => emit(tabId, 'page-favicon-updated', { favicons: favicons || [] }))
  on('did-navigate', (_e, url) => {
    if (isInternalErrorUrl(url)) {
      const orig = extractErrorTargetUrl(url) || entry.url
      entry.url = orig
      emit(tabId, 'did-navigate', { url: orig, isErrorPage: true })
      return
    }
    entry.url = url
    emit(tabId, 'did-navigate', { url })
  })
  on('did-navigate-in-page', (_e, url, isMainFrame) => {
    if (isMainFrame === false) return
    if (isInternalErrorUrl(url)) return
    entry.url = url
    emit(tabId, 'did-navigate-in-page', { url })
  })
  // 页面 preload 里的 ipcRenderer.sendToHost(...)：旧路径靠 <webview> 元素的 ipc-message 事件收到，
  // WebContentsView 没有宿主元素，只能挂在 webContents 上转给壳（能收到就自动保留通行证提示等功能）
  on('ipc-message', (_e, channel, ...args) => emit(tabId, 'ipc-message', { channel, args }))
}

function loadEntry (entry, url) {
  const target = url || entry.url || 'about:blank'
  try {
    entry.url = target
    const p = entry.wc.loadURL(target)
    if (p && typeof p.catch === 'function') {
      p.catch((e) => {
        if (e && (e.errno === -3 || e.code === 'ERR_ABORTED')) return
        console.error('[view-host] loadURL failed', entry.tabId, target.slice(0, 120), e?.code || '', e?.message || e)
      })
    }
  } catch (e) {
    console.error('[view-host] loadURL threw', entry.tabId, target.slice(0, 120), e?.message)
    emit(entry.tabId, 'did-fail-load', {
      errorCode: -300,
      errorDescription: 'ERR_INVALID_URL',
      validatedURL: target,
    })
  }
}

/**
 * 摆放：壳上报的矩形就是网页该占的位置（相对「该视图所属窗口」的内容区左上角）。
 * fromWin 用于归属校验：主窗口壳不能改独立窗口里那个视图的坐标（坐标系不一样，改了就是错位/白屏）。
 */
export function setBounds (tabId, rect, fromWin) {
  const entry = entries.get(tabId)
  if (!entry) return false
  if (fromWin && alive(entry.hostWin) && entry.hostWin !== fromWin) {
    log('setBounds rejected', tabId, 'from=' + fromWin.id, 'host=' + entry.hostWin.id)
    return false
  }
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) { entry.rect = null; return false }
  entry.rect = {
    x: Math.round(rect.x || 0),
    y: Math.round(rect.y || 0),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  }
  if (Number.isFinite(rect.radius)) {
    const r = Math.max(0, Math.round(rect.radius))
    if (entry.borderRadius !== r) {
      entry.borderRadius = r
      try { if (typeof entry.view.setBorderRadius === 'function') entry.view.setBorderRadius(r) } catch {}
    }
  }
  applyBounds(entry)
  return true
}

function applyBounds (entry) {
  if (!entry.rect) return
  try {
    if (entry.wc.isDestroyed()) return
    // 刚被搬到另一个窗口：Electron 在 macOS 上不会把首个 setBounds 的尺寸推给渲染进程
    // （实测页面 innerWidth/visualViewport 卡在 0，视图看着「空白」）。重挂一次，让合成器重建 surface。
    if (entry.rebindPending) {
      entry.rebindPending = false
      const w = hostOf(entry)
      if (alive(w)) {
        try { w.contentView.removeChildView(entry.view) } catch {}
        try { w.contentView.addChildView(entry.view) } catch {}
        notifyAttached(w)
      }
    }
    entry.view.setBounds(entry.rect)
    // 浮层让位期间（设置面板 / 右键菜单 / 拖动预览）不能因为一次 setBounds 就把视图重新露出来。
    // 壳的 layoutViews 会因为窗口 resize、页签重排频繁上报矩形，漏了这条判断菜单就会被页面切掉。
    if (entry.visible && !hiddenByOverlay(entry)) entry.view.setVisible(true)
  } catch (e) { /* 窗口正在销毁时忽略 */ }
}

/** 这个 entry 当前是否被它所在窗口的浮层挡住 */
function hiddenByOverlay (entry) {
  const w = hostOf(entry)
  return !!(w && overlayHidden.get(w.id))
}

/** 显隐：layoutViews 里 classList.toggle('parked') 由壳的代理翻到这里 */
export function setVisible (tabId, on, fromWin) {
  const entry = entries.get(tabId)
  if (!entry) return false
  if (fromWin && alive(entry.hostWin) && entry.hostWin !== fromWin) return false
  entry.visible = !!on
  const want = !!on && !hiddenByOverlay(entry)
  try {
    if (entry.wc.isDestroyed()) return false
    if (want) {
      // 壳的「显隐」与「矩形」是两条 IPC：没有 rect 就先别露出来，等下一拍（避免闪一下 0 尺寸）
      const doShow = () => {
        if (!entry.visible || hiddenByOverlay(entry) || entry.wc.isDestroyed()) return
        applyBounds(entry)
        entry.view.setVisible(true)
        // 从隐藏恢复时合成器不一定主动出帧：补一次整层重绘，避免「恢复后一片白再慢慢出来」
        try { entry.wc.invalidate() } catch {}
      }
      if (entry.rect) doShow()
      else setTimeout(doShow, 16)
    } else {
      entry.view.setVisible(false)
    }
  } catch (e) { console.warn('[view-host] setVisible failed', tabId, e?.message) }
  return true
}

export function isVisible (tabId) {
  const e = entries.get(tabId)
  return !!(e && e.visible)
}

/** 停放 = 隐藏（保留 webContents，切回来零重载） */
export function park (tabId) { return setVisible(tabId, false) }

/**
 * 浮层让位：设置面板/右键菜单/拖动预览/查找栏/模态框出现时整层隐藏，关掉再恢复。
 * 按窗口分别记账：独立窗口里打开设置面板，不能把主窗口正在看的页面也收走。
 */
export function setVisibleAll (on, fromWin) {
  const target = alive(fromWin) ? fromWin : mainWin()
  if (!target) { overlayLog.push({ at: Date.now(), on: !!on, target: null, note: 'no window' }); return false }
  overlayHidden.set(target.id, !on)
  for (const entry of entries.values()) {
    if (alive(entry.hostWin) && entry.hostWin !== target) continue
    // on=true 表示「放回显示」：只把原本就可见的视图放出来（parked 的不能跟着露）；
    // on=false 表示「有浮层，整层收起」。别写反 —— 写反的表现是右键菜单被页面切掉半截。
    const want = on ? entry.visible : false
    try {
      if (entry.wc.isDestroyed()) continue
      if (want) {
        applyBounds(entry)
        entry.view.setVisible(true)
        // 恢复时补一帧整层重绘：浮层刚关掉就露白是最容易被看见的瑕疵
        try { entry.wc.invalidate() } catch {}
      } else {
        entry.view.setVisible(false)
      }
    } catch {}
  }
  overlayLog.push({ at: Date.now(), on: !!on, target: target.id, entries: entries.size, shown: [...entries.values()].filter((e) => { try { return e.view.getVisible() } catch { return false } }).length })
  if (overlayLog.length > 30) overlayLog.shift()
  log('overlay', on ? 'show views' : 'hide views', 'win=' + target.id, entries.size)
  return true
}

export function isOverlayHidden (fromWin) {
  const target = alive(fromWin) ? fromWin : mainWin()
  return !!(target && overlayHidden.get(target.id))
}

/** 壳重排（窗口 resize / 分屏比例变化 / 全屏切换）后按缓存 rect 重设 */
export function relayout (forWin) {
  for (const entry of entries.values()) {
    if (!entry.visible) continue
    if (alive(forWin) && alive(entry.hostWin) && entry.hostWin !== forWin) continue
    applyBounds(entry)
  }
}

/**
 * 截取当前可见的页面视图（PNG dataURL + 各自的矩形）。
 * 用途：壳要打开设置面板/模态框时，先把网页画面冻结成一张图铺在壳里，
 * 收掉原生层就不露出底色（原生层不在壳 webContents 的合成里，capturePage 截不到）。
 * 默认只截主窗口上的视图（freezeLayer 只存在于主窗口壳）。
 */
/** 最近一次成功截到的画面：tabId -> { dataUrl, rect, at }。浮层遮挡/截空时用来补齐 */
const recentShots = new Map()
const SHOT_TTL = 2500

export async function captureVisible (forWin) {
  const target = alive(forWin) ? forWin : mainWin()
  const out = []
  const got = new Set()
  const now = Date.now()

  for (const entry of entries.values()) {
    if (!entry.visible || !entry.rect) continue
    if (target && alive(entry.hostWin) && entry.hostWin !== target) continue
    if (hiddenByOverlay(entry)) continue
    try {
      if (entry.wc.isDestroyed()) continue
      const img = await entry.wc.capturePage()
      if (!img || img.isEmpty()) continue
      const dataUrl = 'data:image/png;base64,' + img.toPNG().toString('base64')
      out.push({ tabId: entry.tabId, rect: { ...entry.rect }, dataUrl })
      got.add(entry.tabId)
      recentShots.set(entry.tabId, { dataUrl, rect: { ...entry.rect }, at: Date.now() })
    } catch {}
  }

  // 竞态兜底：壳的浮层让位是 40ms 去抖，可能在「壳决定截图」和「主进程真正截图」之间
  // 把视图收起来了（overlayHidden），这时本函数会跳过它 → 冻结层拿到空数组 → 面板一打开
  // 就是底色。用最近 2.5 秒内成功截到的同页签画面补上，宁可差一帧也不露白。
  for (const [tabId, shot] of recentShots) {
    if (got.has(tabId)) continue
    if (now - shot.at > SHOT_TTL) { recentShots.delete(tabId); continue }
    const entry = entries.get(tabId)
    if (!entry || entry.wc.isDestroyed()) { recentShots.delete(tabId); continue }
    if (target && alive(entry.hostWin) && entry.hostWin !== target) continue
    // 只补「逻辑上此刻应在显示」的页签（被浮层让位遮挡的也算），已停放的不要糊上来
    if (!entry.visible) continue
    const rect = entry.rect || shot.rect
    if (!rect) continue
    out.push({ tabId, rect: { ...rect }, dataUrl: shot.dataUrl })
    log('capture fallback', tabId)
  }
  return out
}

/** 壳主动要求刷新（刷新按钮 / 找回画面） */
export function reload (tabId, url) {
  const entry = entries.get(tabId)
  if (!entry) return false
  try {
    if (entry.wc.isDestroyed()) return false
    if (url) loadEntry(entry, url)
    else entry.wc.reload()
    return true
  } catch { return false }
}

export function loadURL (tabId, url) {
  const entry = entries.get(tabId)
  if (!entry) return false
  loadEntry(entry, url)
  return true
}

export function getURL (tabId) {
  const entry = entries.get(tabId)
  if (!entry) return ''
  try { return entry.wc.isDestroyed() ? entry.url : entry.wc.getURL() || entry.url } catch { return entry.url || '' }
}

function destroyEntry (entry, opts = {}) {
  entries.delete(entry.tabId)
  recentShots.delete(entry.tabId)
  try {
    const w = hostOf(entry)
    if (w && entry.view) w.contentView.removeChildView(entry.view)
  } catch {}
  // 清理不能依赖 wc.close() 的结果：页面在 beforeunload 里 returnValue 就能把 close 拦下来，
  // 那样视图摘了、渲染进程还挂在后台 = 僵尸进程（内存/CPU 都漏）。所以 close 之后留一个
  // 超时兜底，仍在就 destroy() 硬杀（destroy 不走 beforeunload，一定会回收）。
  const wc = entry.wc
  try { if (wc && !wc.isDestroyed()) wc.close() } catch {}
  if (wc) {
    setTimeout(() => {
      try { if (!wc.isDestroyed()) { wc.destroy(); log('force destroy', entry.tabId) } } catch {}
    }, 400)
  }
  if (!opts.quiet) log('destroy', entry.tabId)
}

/**
 * 销毁一个页签的视图（内存回收 / 关页签）。
 * fromWin 用于归属校验：主窗口壳在拖出后回收旧占位时，不该把独立窗口里正在看的页面杀掉。
 */
export function destroy (tabId, fromWin) {
  const entry = entries.get(tabId)
  if (!entry) return false
  if (fromWin && alive(entry.hostWin) && entry.hostWin !== fromWin) {
    log('destroy refused (hosted elsewhere)', tabId, 'win=' + fromWin.id)
    return false
  }
  destroyEntry(entry)
  return true
}

export function destroyAll () {
  for (const entry of [...entries.values()]) destroyEntry(entry)
}

/** 按容器销毁（容器被删/休眠但页签已不在任何壳里时兜底，避免孤儿渲染进程） */
export function destroyByContainer (containerId) {
  let n = 0
  for (const entry of [...entries.values()]) {
    if (entry.containerId !== containerId) continue
    destroyEntry(entry)
    n++
  }
  return n
}

/** 排查/修复：把视图摘下再挂回同一窗口，逼合成器重建 surface 并把 bounds 重新推给渲染进程 */
export function reattachView (tabId) {
  const entry = entries.get(tabId)
  if (!entry) return null
  const w = hostOf(entry)
  if (!alive(w)) return null
  const rect = entry.rect
  try {
    w.contentView.removeChildView(entry.view)
    w.contentView.addChildView(entry.view)
    notifyAttached(w)
    if (rect) entry.view.setBounds(rect)
    entry.view.setVisible(!!entry.visible)
    entry.wc.invalidate()
  } catch (e) {
    return { ok: false, reason: String(e && e.message) }
  }
  return { ok: true, rect, visible: entry.visible, bounds: entry.view.getBounds() }
}

// ---------------- 阶段 2：跨窗口搬视图（零重载的核心） ----------------

/**
 * 把一个 entry 搬到目标窗口：先从原宿主 removeChildView，再 addChildView 到目标窗口。
 * 全程不 loadURL / 不 reload —— 滚动位置、视频播放进度、表单内容全部保留。
 * 搬完先隐藏并清空 rect（坐标系换成目标窗口内容区，等目标窗口的壳重新上报）。
 */
function moveEntry (entry, targetWin) {
  if (!entry || !alive(targetWin)) return false
  if (entry.hostWin === targetWin) return true
  const prev = entry.hostWin
  try {
    if (alive(prev) && prev !== targetWin) prev.contentView.removeChildView(entry.view)
  } catch {}
  try {
    if (entry.wc.isDestroyed()) return false
    targetWin.contentView.addChildView(entry.view)
    notifyAttached(targetWin)
    entry.hostWin = targetWin
    entry.visible = false
    entry.rect = null
    entry.rebindPending = true // 等目标窗口的壳上报 rect 时再重挂 + 设尺寸（见 applyBounds）
    entry.view.setVisible(false)
    // 换了父窗口，合成器要重新出帧：补两次整层重绘，避免拖出/收回后先露一块底色
    try { entry.wc.invalidate() } catch {}
    setTimeout(() => {
      try { if (!entry.wc.isDestroyed()) entry.wc.invalidate() } catch {}
    }, 120)
    log('move', entry.tabId, (prev && prev.id) + ' -> ' + targetWin.id)
    return true
  } catch (e) {
    console.warn('[view-host] moveEntry failed', entry.tabId, e?.message)
    return false
  }
}

/** 从当前窗口摘下但**不销毁**（页面继续活着，这是零重载拖出的关键） */
export function removeView (tabId) {
  const entry = entries.get(tabId)
  if (!entry) return null
  try { const w = hostOf(entry); if (w) w.contentView.removeChildView(entry.view) } catch {}
  entry.visible = false
  try { entry.view.setVisible(false) } catch {}
  return entry.view
}

/** 把已有视图挂到指定窗口（底层原语；拖出/收回走 detachToWindow / reattachToMain） */
export function addViewToWindow (targetWin, tabId) {
  const entry = entries.get(tabId)
  if (!entry || !alive(targetWin)) return false
  return moveEntry(entry, targetWin)
}

/** 窗口内容区矩形（原生视图坐标系：原点在内容区左上角，不含标题栏） */
function contentRect (w) {
  try {
    const b = w.getContentBounds ? w.getContentBounds() : w.getBounds()
    return { x: 0, y: 0, width: Math.max(0, Math.round(b.width)), height: Math.max(0, Math.round(b.height)) }
  } catch {
    return null
  }
}

/**
 * 把一个容器搬进独立窗口：该容器所有页签的视图一起搬过去（不只是 activeTab ——
 * 独立窗口里切页签也要零重载，没搬过去的那些等切到时就没有活页面了）。
 * 调用时机：独立窗口壳 did-finish-load 之后（太早挂会被窗口初始化的首次布局覆盖）；
 * 阶段 4「拖动中建窗」是例外：新壳还没加载完就搬，靠 opts.fill 直接铺满内容区。
 * @param {object} [opts] { fill: true } 不等新壳上报 rect，按内容区矩形立刻铺满可见页签
 * @returns {number} 搬过去的视图数
 */
export function detachToWindow (containerId, targetWin, opts = {}) {
  if (!alive(targetWin)) return 0
  registerHostWindow(targetWin, { kind: 'detached', containerId })
  // 搬之前哪些页签是可见的：fill 时只让它们立刻铺满，避免同容器多个页签叠在同一个位置
  const visibleBefore = new Set()
  for (const entry of entries.values()) {
    if (entry.containerId === containerId && entry.visible) visibleBefore.add(entry.tabId)
  }
  let n = 0
  for (const entry of entries.values()) {
    if (entry.containerId !== containerId) continue
    if (moveEntry(entry, targetWin)) n++
  }
  // 阶段 4（拖动中建窗）：新窗口的壳还在加载，等它上报 rect 会白屏一拍。
  // 直接把内容区矩形写给该容器此刻可见的页签 —— 拖动途中用户看到的就是这块真实页面。
  if (opts && opts.fill) {
    const rect = contentRect(targetWin)
    if (rect && rect.width > 0 && rect.height > 0) {
      for (const entry of entries.values()) {
        if (entry.containerId !== containerId || entry.hostWin !== targetWin) continue
        entry.rect = rect
        if (visibleBefore.has(entry.tabId)) {
          entry.visible = true
          applyBounds(entry) // 含 rebindPending 的表面重建
        }
      }
    }
  }
  // 搬过去的视图先等新壳上报 rect；新壳那边没有活页面（从未建过）时它自己会 viewCreate 新建
  log('detach', containerId, 'win=' + targetWin.id, 'views=' + n, opts && opts.fill ? 'fill' : '')
  return n
}

/** 收回：把容器的视图从独立窗口搬回主窗口（窗口关闭时自动调用，页面不重载） */
export function reattachToMain (containerId) {
  const mw = mainWin()
  if (!mw) return 0
  let n = 0
  for (const entry of entries.values()) {
    if (entry.containerId !== containerId) continue
    if (moveEntry(entry, mw)) n++
  }
  log('reattach', containerId, 'views=' + n)
  return n
}

/** 判断某个 webContentsId 是否属于主窗口内的嵌入式标签页（独立窗口、侧栏、浮层一律返回 false） */
export function isEmbeddedMainTabWc (wcId) {
  if (!wcId) return false
  for (const entry of entries.values()) {
    try {
      if (entry.wc && !entry.wc.isDestroyed() && entry.wc.id === wcId) {
        const w = hostOf(entry)
        const meta = w ? hostWindows.get(w.id) : null
        return !!(meta && meta.kind === 'main')
      }
    } catch {}
  }
  return false
}

/** 排查用：当前所有视图挂在哪 */
export function debugInfo () {
  return [...entries.values()].map((e) => ({
    tabId: e.tabId,
    containerId: e.containerId,
    windowId: hostOf(e)?.id ?? null,
    visible: e.visible,
    hasRect: !!e.rect,
    rect: e.rect,
    viewBounds: (() => { try { return e.view.getBounds() } catch { return null } })(),
    wcOwnerWin: (() => { try { return e.wc.isDestroyed() ? null : (e.wc.getOwnerBrowserWindow()?.id ?? null) } catch { return null } })(),
    wcId: (() => { try { return e.wc.isDestroyed() ? null : e.wc.id } catch { return null } })(),
    // 真实可见性：setVisibleAll 只翻 view 的显隐，不动 entry.visible，
    // 排查「浮层被页面遮挡」必须看这个值
    viewVisible: (() => { try { return e.view.getVisible() } catch { return null } })(),
  }))
}

/** 浮层让位的记账状态（按窗口）+ 最近调用，排查遮挡用 */
export function overlayState () {
  return { windows: overlayWindows(), log: overlayLog.slice(-10) }
}

function overlayWindows () {
  return BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
    .map((w) => ({ winId: w.id, overlayHidden: !!overlayHidden.get(w.id) }))
}