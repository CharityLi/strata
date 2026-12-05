/**
 * 链接轻预览浮窗（Glance）—— 阶段 F4。
 *
 * 场景：网页里一个链接想看两眼，又不想为它开一个页签（更不想污染当前页签的浏览历史）。
 * 做法：在主窗口里临时叠两块原生 WebContentsView ——
 *   backdrop —— 铺满内容区的半透明遮罩，同时画出居中卡片的外壳（顶部 38px 操作栏 + 卡片描边）。
 *               标题栏里的「在新标签打开 / 关闭」是普通 DOM 按钮，点遮罩空白处直接关。
 *   page     —— 真正的网页，摆在卡片内容区（宽度约窗口 76%、最大 1040px；高度约 80%、最大 720px，
 *               顶部留 38px 给操作栏）。**复用源容器的 partition**，所以登录态、账套与源页签完全一致，
 *               不存在「预览里是未登录的游客」这种事。
 *
 * 层级（审计 A11 / 规则 R7）：向 view-host 登记为 'glance' 层，视图顺序仍由 view-host 统一决定。
 * 注意：view-host 的 LAYER_ORDER 目前只有 page / sidebarShell / sidebarSite / overlay 四层，
 * 'glance' 尚未收录进那张表（本波次不改 view-host），所以打开/重排时我们自己把两块视图
 * addChildView 到最上面（对已存在的子视图 = 置顶），关掉后再调一次 applyViewOrder 把
 * 页面/侧栏/浮层的顺序整体重放回原样。等 LAYER_ORDER 收录 'glance' 后这段可以退化成一次 applyViewOrder。
 *
 * 与 popover-host 的分工：popover 是「小卡片、跟着锚点走」，Glance 是「整窗居中大预览」，
 * 两者互不替代；Glance 打开期间弹 popover（比如下载面板）会被 popover 盖住，这是可接受的取舍。
 *
 * 交互信号为什么走 hash：backdrop 是一张 data: URL 的静态页，没有 preload（本波次不新增预加载文件），
 * 所以按钮不直接调 IPC，而是把 location.hash 改成 #promote / #close / #outside，
 * 主进程在 did-navigate-in-page 里收到后 preventDefault 语义地处理并立刻把 hash 清空。
 * 用 hash 而不是 console-message / ipc-message：前者在同一文档内可重复触发，后两者的
 * 事件签名在 Electron 44 上不稳定（console-message 已改成单对象参数）。
 */
import { BrowserWindow, WebContentsView, ipcMain, webContents } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as viewHost from './view-host.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const GLANCE_SPACE_PRELOAD = path.join(__dirname, '../preload/glance-space.cjs')

/** 卡片顶部操作栏高度（与 backdrop 页里的 CSS 必须一致） */
const BAR_H = 38
const CARD_MAX_W = 1040
const CARD_MAX_H = 720
const CARD_W_RATIO = 0.76
const CARD_H_RATIO = 0.8
const CARD_MIN_W = 360
const CARD_MIN_H = 260

/** win.id -> { win, backdrop, backdropWc, page, pageWc, url, title, containerId, partition, hooked } */
const hosts = new Map()
let layerRegistered = false
let ipcReady = false
let registeredGetManager = null

function alive (w) {
  try { return !!w && !w.isDestroyed() } catch { return false }
}

function safeUrl (wc) {
  try { return wc && !wc.isDestroyed() ? wc.getURL() || '' : '' } catch { return '' }
}

function safeTitle (wc) {
  try { return wc && !wc.isDestroyed() ? wc.getTitle() || '' : '' } catch { return '' }
}

/** 把键盘焦点可靠交给轻预览内容页（视图可见并摆完位置之后调用） */
function focusGlancePage (host) {
  if (!host || !alive(host.win) || hosts.get(host.win.id) !== host) return
  const wc = host.pageWc
  if (!wc || wc.isDestroyed()) return
  try { if (host.win.isFocused()) host.win.focus() } catch {}
  try { wc.focus() } catch {}
}

/** 关闭轻预览后把键盘焦点还原回触发页签（或当前激活页签），防止再次按空格/快捷键失灵 */
function restoreFocusToSource (win, sourceWcId, getMgr) {
  if (!alive(win) || hosts.get(win.id)) return
  try { if (win.isFocused()) win.focus() } catch {}
  if (sourceWcId) {
    try {
      const src = webContents.fromId(sourceWcId)
      if (src && !src.isDestroyed()) { src.focus(); return }
    } catch {}
  }
  try {
    const mgr = getMgr?.() || registeredGetManager?.()
    const cid = mgr?.activeId
    const c = cid ? mgr.get?.(cid) : null
    const tid = c?.activeTabId
    const wcId = tid ? mgr.webContentsIdOf?.(tid) : null
    const wc = wcId ? webContents.fromId(wcId) : null
    if (wc && !wc.isDestroyed()) { wc.focus(); return }
  } catch {}
  try { win.webContents.focus() } catch {}
}

// ---------------------------------------------------------------- 层级登记

function ensureLayer () {
  if (layerRegistered) return
  layerRegistered = true
  viewHost.registerLayer('glance', (win) => {
    const h = win ? hosts.get(win.id) : null
    if (!h) return null
    return [h.backdrop, h.page]
  })
}

/** 把 Glance 的两块视图提到这个窗口最上面（contentView.addChildView 对已存在子视图 = 置顶） */
function raiseGlance (host) {
  const win = host && host.win
  if (!alive(win)) return false
  try {
    if (host.backdrop && !host.backdrop.isDestroyed()) win.contentView.addChildView(host.backdrop)
    if (host.page && !host.page.isDestroyed()) win.contentView.addChildView(host.page)
    return true
  } catch (e) {
    console.warn('[glance] raise failed', e?.message)
    return false
  }
}

// ---------------------------------------------------------------- 几何

/** 卡片几何（相对窗口内容区左上角，与原生视图同一套坐标） */
function geometryOf (win) {
  let w = 1200
  let h = 800
  try {
    const b = win.getContentBounds ? win.getContentBounds() : win.getBounds()
    w = Math.max(1, Math.round(b.width))
    h = Math.max(1, Math.round(b.height))
  } catch {}
  const cardW = Math.max(CARD_MIN_W, Math.min(CARD_MAX_W, Math.round(w * CARD_W_RATIO)))
  const cardH = Math.max(CARD_MIN_H, Math.min(CARD_MAX_H, Math.round(h * CARD_H_RATIO)))
  const cardX = Math.round((w - cardW) / 2)
  const cardY = Math.round((h - cardH) / 2)
  return {
    full: { x: 0, y: 0, width: w, height: h },
    card: { x: cardX, y: cardY, width: cardW, height: cardH },
    // 内缩 1px：让卡片自己的 1px 描边与圆角露在网页视图外面（页面视图自己也有圆角）
    page: {
      x: cardX + 1,
      y: cardY + BAR_H,
      width: Math.max(1, cardW - 2),
      height: Math.max(1, cardH - BAR_H - 1),
    },
  }
}

function applyGeometry (host) {
  const win = host && host.win
  if (!alive(win)) return null
  const g = geometryOf(win)
  try {
    if (host.backdrop && !host.backdrop.isDestroyed()) host.backdrop.setBounds(g.full)
    if (host.page && !host.page.isDestroyed()) host.page.setBounds(g.page)
  } catch (e) { console.warn('[glance] setBounds failed', e?.message) }
  // 卡片外壳画在 backdrop 里，所以卡片矩形必须由主进程告诉它（不靠 CSS 猜，保证与网页视图严丝合缝）
  sendJS(host.backdropWc, 'window.__fxkGlanceLayout && window.__fxkGlanceLayout(' + JSON.stringify({ card: g.card, bar: BAR_H }) + ')')
  return g
}

function sendJS (wc, code) {
  if (!wc || wc.isDestroyed()) return
  try {
    const p = wc.executeJavaScript(code, true)
    if (p && typeof p.catch === 'function') p.catch(() => {})
  } catch {}
}

function pushMeta (host) {
  if (!host) return
  const title = host.title || ''
  const url = host.url || ''
  sendJS(host.backdropWc, 'window.__fxkGlanceMeta && window.__fxkGlanceMeta(' + JSON.stringify({ title, url }) + ')')
}

// ---------------------------------------------------------------- backdrop 页（静态，无 preload）

const BACKDROP_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<style>
  html,body{margin:0;height:100%;background:transparent;overflow:hidden;
    font:13px/1.45 -apple-system,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif;
    color:#0f172a;user-select:none;cursor:default}
  /* 遮罩：半透明冷灰 + 毛玻璃。原生视图之间的 backdrop-filter 不一定能吃到下层页面像素，
     吃不到时就是一层干净的半透明压暗，观感仍然成立（不做成纯黑，避免深色主题下像断电）。 */
  #stage{position:fixed;inset:0;background:rgba(15,23,42,.34);backdrop-filter:blur(4px) saturate(.9)}
  #card{position:absolute;left:0;top:0;width:0;height:0;box-sizing:border-box;border-radius:14px;
    background:rgba(255,255,255,.82);border:1px solid rgba(15,23,42,.14);
    box-shadow:0 26px 68px rgba(15,23,42,.30);overflow:hidden}
  #bar{height:38px;box-sizing:border-box;display:flex;align-items:center;gap:10px;padding:0 8px 0 13px;
    border-bottom:1px solid rgba(15,23,42,.08)}
  #bar .dot{width:8px;height:8px;border-radius:50%;background:#38bdf8;flex:none}
  #bar .txt{flex:1;min-width:0;display:flex;align-items:baseline;gap:8px}
  #bar #title{font-size:12.5px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #bar #url{font-size:11px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:52%}
  #bar .acts{display:flex;gap:6px;flex:none}
  #bar button{height:24px;padding:0 10px;border-radius:6px;border:1px solid rgba(15,23,42,.14);
    background:rgba(255,255,255,.92);color:#0f172a;font-size:11.5px;font-weight:600;cursor:pointer;
    transition:background-color .12s,border-color .12s}
  #bar button:hover{background:#fff;border-color:rgba(15,23,42,.26)}
  #bar button#promote{background:#0f172a;border-color:#0f172a;color:#fff}
  #bar button#promote:hover{background:#1e293b}
  @media (prefers-color-scheme:dark){
    html,body{color:#e2e8f0}
    #card{background:rgba(24,30,40,.86);border-color:rgba(255,255,255,.12)}
    #bar{border-bottom-color:rgba(255,255,255,.08)}
    #bar #url{color:#94a3b8}
    #bar button{background:rgba(30,41,59,.92);border-color:rgba(255,255,255,.14);color:#e2e8f0}
    #bar button#promote{background:#e2e8f0;border-color:#e2e8f0;color:#0f172a}
  }
</style></head>
<body>
  <div id="stage">
    <div id="card">
      <div id="bar">
        <span class="dot"></span>
        <span class="txt"><span id="title">正在加载…</span><span id="url"></span></span>
        <span class="acts">
          <button id="promote" title="在源容器里新建页签打开（离开轻预览）">在新标签打开</button>
          <button id="close" title="关闭轻预览（Esc）">关闭 Esc</button>
        </span>
      </div>
    </div>
  </div>
<script>
  (function () {
    var card = document.getElementById('card')
    var title = document.getElementById('title')
    var url = document.getElementById('url')
    window.__fxkGlanceLayout = function (l) {
      if (!l || !l.card) return
      card.style.left = l.card.x + 'px'
      card.style.top = l.card.y + 'px'
      card.style.width = l.card.width + 'px'
      card.style.height = l.card.height + 'px'
    }
    window.__fxkGlanceMeta = function (m) {
      if (!m) return
      title.textContent = m.title || m.url || '轻预览'
      url.textContent = m.url || ''
      url.title = m.url || ''
    }
    // 信号统一走 hash：主进程收到后立刻清空，所以同一个按钮连点也能重复触发
    function signal (name) { try { location.hash = '#' + name } catch (e) {} }
    document.getElementById('promote').addEventListener('click', function (e) { e.stopPropagation(); signal('promote') })
    document.getElementById('close').addEventListener('click', function (e) { e.stopPropagation(); signal('close') })
    // 点卡片外（遮罩空白处）= 直接关闭；点卡片外壳（标题栏空白）不算
    document.getElementById('stage').addEventListener('mousedown', function (e) {
      if (e.target && (e.target.id === 'stage' || e.target.id === 'card')) signal('outside')
    })
  })()
</script>
</body></html>`

function backdropDataUrl () {
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(BACKDROP_HTML)
}

// ---------------------------------------------------------------- 建 / 关

function createBackdrop (host) {
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      backgroundThrottling: false,
      // 静态外壳页：不需要任何站点身份，也不该带 UA / 语言以外的痕迹
      spellcheck: false,
    },
  })
  try { view.setBackgroundColor('#00000000') } catch {}
  const wc = view.webContents
  host.backdrop = view
  host.backdropWc = wc
  try { view.setBounds(geometryOf(host.win).full) } catch {}
  try { view.setVisible(false) } catch {}
  try { wc.loadURL(backdropDataUrl()) } catch (e) { console.warn('[glance] backdrop load failed', e?.message) }

  wc.on('did-finish-load', () => { try { applyGeometry(host); pushMeta(host) } catch {} })
  // 按钮信号
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
    if (isMainFrame === false) return
    const hash = String(url || '').split('#')[1] || ''
    if (!hash) return
    // 立刻清空 hash：不清空的话「再点同一个按钮」不会触发新的 in-page 导航
    sendJS(wc, 'location.hash = ""')
    if (hash === 'promote') { try { promoteGlance(host.win, host.getManager?.()) } catch (e) { console.warn('[glance] promote failed', e?.message) } }
    else if (hash === 'close' || hash === 'outside') { try { closeGlance(host.win) } catch (e) { console.warn('[glance] close failed', e?.message) } }
  })
  // Esc 或空格：焦点在遮罩上时直接关 Glance（类似 macOS Quick Look）
  wc.on('before-input-event', (ev, input) => {
    if (!input || input.type !== 'keyDown') return
    const k = String(input.key || '')
    const c = String(input.code || '')
    const isEsc = k === 'Escape'
    const isSpace = (c === 'Space' || k === ' ') && !input.meta && !input.control && !input.alt && !input.shift
    if (!isEsc && !isSpace) return
    try { ev.preventDefault() } catch {}
    try { closeGlance(host.win) } catch {}
  })
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e) => { e.preventDefault() })
  return view
}

function createPage (host) {
  const partition = host.partition
  const view = new WebContentsView({
    webPreferences: {
      // 复用源容器的 partition —— 登录态/账套一致，这是 Glance 能用的前提
      ...(partition ? { partition } : {}),
      preload: GLANCE_SPACE_PRELOAD,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      // 预览期间用户可能就盯着这一页看视频：不许节流
      backgroundThrottling: false,
    },
  })
  try { view.setBackgroundColor('#ffffff') } catch {}
  try { if (typeof view.setBorderRadius === 'function') view.setBorderRadius(13) } catch {}
  const wc = view.webContents
  host.page = view
  host.pageWc = wc
  try { view.setBounds(geometryOf(host.win).page) } catch {}
  try { view.setVisible(false) } catch {}

  wc.on('page-title-updated', (_e, title) => { host.title = String(title || ''); pushMeta(host) })
  const syncUrl = (_e, url, isMainFrame) => {
    if (isMainFrame === false) return
    if (url) host.url = url
    pushMeta(host)
  }
  wc.on('did-navigate', syncUrl)
  wc.on('did-navigate-in-page', syncUrl)
  wc.on('dom-ready', () => {
    if (hosts.get(host.win?.id) === host && host.openedAt && Date.now() - host.openedAt < 4000) {
      focusGlancePage(host)
    }
  })
  wc.on('did-finish-load', () => { host.url = safeUrl(wc) || host.url; if (!host.title) host.title = safeTitle(wc); pushMeta(host) })
  // 预览里的 Esc：先关 Glance，不把 Esc 漏给网页（避免「网页弹窗关了、浮窗还在」）
  // 若页面尚在加载中或落入非 http(s) 错误页时按纯空格，也直接关 Glance，防止空格关不掉
  wc.on('before-input-event', (ev, input) => {
    if (!input || input.type !== 'keyDown') return
    const k = String(input.key || '')
    const c = String(input.code || '')
    if (k === 'Escape') {
      try { ev.preventDefault() } catch {}
      try { closeGlance(host.win) } catch {}
      return
    }
    const isPureSpace = (c === 'Space' || k === ' ') && !input.meta && !input.control && !input.alt && !input.shift
    if (isPureSpace && (wc.isLoading() || !/^https?:\/\//i.test(safeUrl(wc)))) {
      try { ev.preventDefault() } catch {}
      try { closeGlance(host.win) } catch {}
    }
  })
  // 预览里的新窗口请求：留在预览里加载，绝不新开页签（想开就点「在新标签打开」）
  wc.setWindowOpenHandler(({ url }) => {
    if (url && /^https?:/i.test(url)) { try { wc.loadURL(url) } catch {} }
    return { action: 'deny' }
  })
  return view
}

/**
 * 打开（或复用）轻预览浮窗。
 * @param {object} win 目标窗口（一般是主窗口）
 * @param {{url:string, partition?:string, containerId?:string}} opts
 */
export function openGlance (win, opts = {}) {
  if (!alive(win)) return { ok: false, error: 'no-window' }
  const url = String(opts.url || '').trim()
  if (!url) return { ok: false, error: 'no-url' }
  const containerId = opts.containerId ? String(opts.containerId) : null
  const rawPart = String(opts.partition || '')
  const partition = rawPart
    ? (/^(persist|temp):/.test(rawPart) ? rawPart : viewHost.normalizePartition(rawPart, containerId))
    : (containerId ? viewHost.normalizePartition('', containerId) : '')

  ensureLayer()
  const exist = hosts.get(win.id)
  if (exist && alive(exist.win)) {
    exist.url = url
    exist.title = ''
    exist.containerId = containerId
    exist.partition = partition
    exist.openedAt = Date.now()
    if (opts.sourceWcId && opts.sourceWcId !== exist.pageWc?.id && opts.sourceWcId !== exist.backdropWc?.id) {
      exist.sourceWcId = opts.sourceWcId
    }
    if (opts.getManager) exist.getManager = opts.getManager
    try { exist.pageWc.loadURL(url) } catch {}
    try { exist.backdrop.setVisible(true); exist.page.setVisible(true) } catch {}
    applyGeometry(exist)
    pushMeta(exist)
    raiseGlance(exist)
    focusGlancePage(exist)
    setTimeout(() => focusGlancePage(exist), 60)
    return { ok: true, url, reused: true }
  }

  let sourceWcId = opts.sourceWcId || null
  if (!sourceWcId) {
    try {
      const focused = webContents.getFocusedWebContents()
      if (focused && !focused.isDestroyed()) sourceWcId = focused.id
    } catch {}
  }

  const host = {
    win, backdrop: null, backdropWc: null, page: null, pageWc: null,
    url, title: '', containerId, partition, hooked: false,
    sourceWcId, openedAt: Date.now(),
    getManager: opts.getManager || registeredGetManager,
  }
  hosts.set(win.id, host)
  createBackdrop(host)
  createPage(host)

  try {
    win.contentView.addChildView(host.backdrop)
    win.contentView.addChildView(host.page)
    host.backdrop.setVisible(true)
    host.page.setVisible(true)
  } catch (e) { console.warn('[glance] addChildView failed', e?.message) }

  applyGeometry(host)
  pushMeta(host)

  // 窗口尺寸变化：两块视图 + 卡片外壳一起重算
  if (!host.hooked) {
    host.hooked = true
    const relayout = () => { try { if (hosts.get(win.id) === host) applyGeometry(host) } catch {} }
    for (const ev of ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'restore']) {
      try { win.on(ev, relayout) } catch {}
    }
    // 窗口重新获得焦点时补一次置顶：期间可能有别处调过 applyViewOrder 把页面/侧栏重排上来
    try { win.on('focus', () => { if (hosts.get(win.id) === host) raiseGlance(host) }) } catch {}
    try { win.once('closed', () => { hosts.delete(win.id) }) } catch {}
  }

  try {
    const p = host.pageWc.loadURL(url)
    if (p && typeof p.catch === 'function') p.catch((e) => console.warn('[glance] load failed', url.slice(0, 80), e?.message))
  } catch (e) { console.warn('[glance] loadURL threw', e?.message) }
  focusGlancePage(host)
  setTimeout(() => focusGlancePage(host), 60)
  console.log('[glance] open', url.slice(0, 120), 'partition=' + (partition || '(default)'))
  return { ok: true, url }
}

/** 关闭轻预览浮窗（幂等）。返回是否真的关掉了一个。 */
export function closeGlance (win, opts = {}) {
  if (!alive(win)) return false
  const host = hosts.get(win.id)
  if (!host) return false
  const sourceWcId = host.sourceWcId || null
  const getMgr = host.getManager || registeredGetManager
  hosts.delete(win.id)
  for (const key of ['backdrop', 'page']) {
    const view = host[key]
    if (!view) continue
    try { win.contentView.removeChildView(view) } catch {}
    try { if (!view.isDestroyed()) view.setVisible(false) } catch {}
  }
  for (const key of ['backdropWc', 'pageWc']) {
    const wc = host[key]
    if (!wc) continue
    try { if (!wc.isDestroyed()) wc.close() } catch {}
    setTimeout(() => { try { if (wc && !wc.isDestroyed()) wc.destroy() } catch {} }, 300)
  }
  host.backdrop = null
  host.page = null
  // 关掉之后把页面/侧栏/浮层的顺序整体重放回原样
  try { viewHost.applyViewOrder(win) } catch {}
  // 还原焦点到原页签（移除子视图后 macOS/Chromium 不会自动归还焦点，导致无法继续空格预览或使用快捷键）
  if (opts.restoreFocus !== false) {
    restoreFocusToSource(win, sourceWcId, getMgr)
    setTimeout(() => restoreFocusToSource(win, sourceWcId, getMgr), 50)
  }
  console.log('[glance] close win=' + win.id)
  return true
}

/**
 * 把当前预览的网址在原容器里新建页签打开，并关闭预览。
 * @returns {{ok:boolean, tabId?:string|null, containerId?:string|null, url?:string, error?:string}}
 */
export function promoteGlance (win, manager) {
  const host = win && alive(win) ? hosts.get(win.id) : null
  if (!host) return { ok: false, error: 'not-open' }
  const url = String(host.url || safeUrl(host.pageWc) || '').trim()
  const containerId = host.containerId
  closeGlance(win, { restoreFocus: false })
  if (!url) return { ok: false, error: 'no-url' }
  if (!manager || !containerId) return { ok: false, error: 'no-target', url }
  try {
    const tab = manager.createTab(containerId, url, { background: false })
    try { manager.activateContainer?.(containerId) } catch {}
    return { ok: !!tab, tabId: tab?.id || null, containerId, url }
  } catch (e) {
    console.warn('[glance] promote failed', e?.message)
    return { ok: false, error: String(e?.message || e), url }
  }
}

/** 预览是否开着（不传 win = 任意窗口） */
export function isGlanceOpen (win) {
  if (win) return !!hosts.get(win.id)
  return hosts.size > 0
}

/** 当前预览信息（排查/测试用） */
export function glanceInfo (win) {
  const host = win ? hosts.get(win.id) : null
  if (!host) return null
  return { windowId: win.id, url: host.url, title: host.title, containerId: host.containerId, partition: host.partition, bounds: (() => { try { return host.page.getBounds() } catch { return null } })() }
}

/**
 * Esc 优先关 Glance（供 app-keys.js 的 before-input-event 调用）。
 * 从 webContents 反查窗口：壳页面 / 弹层 / 独立窗口都走这一条。
 * @returns {boolean} 是否吃掉了这次 Esc
 */
export function handleEscape (wc) {
  const win = windowOfWc(wc)
  if (win && hosts.get(win.id)) { closeGlance(win); return true }
  // 兜底：全应用只有一个窗口开着 Glance（比如焦点在别的窗口的壳里）
  if (hosts.size === 1) {
    const only = [...hosts.keys()][0]
    const w = BrowserWindow.fromId(only)
    if (alive(w)) { closeGlance(w); return true }
  }
  return false
}

function windowOfWc (wc) {
  if (!wc) return null
  try { const w = BrowserWindow.fromWebContents(wc); if (alive(w)) return w } catch {}
  try { const w = wc.getOwnerBrowserWindow?.(); if (alive(w)) return w } catch {}
  return null
}

/** 注册 IPC：fxk:glance:open / close / promote */
export function registerGlanceIpc ({ ipcMain: ipc, senderWin, getManager } = {}) {
  const bus = ipc || ipcMain
  if (getManager) registeredGetManager = getManager
  if (!bus || ipcReady) return
  ipcReady = true
  const winOf = (e) => {
    try {
      const w = senderWin ? senderWin(e) : BrowserWindow.fromWebContents(e.sender)
      if (alive(w)) return w
    } catch {}
    return windowOfWc(e?.sender) || null
  }
  bus.handle('fxk:glance:open', (e, opts = {}) => {
    const win = winOf(e)
    if (!win) return { ok: false, error: 'no-window' }
    const manager = (() => { try { return getManager?.() || null } catch { return null } })()
    const payload = { ...opts }
    // 没显式给 partition 时按 containerId 兜底（前端只传 containerId 也能保持登录态）
    if (!payload.partition && !payload.containerId) {
      try {
        const found = manager?.findTab?.(opts.tabId)
        if (found?.container) { payload.containerId = found.container.id; payload.partition = found.container.partition }
      } catch {}
    }
    return openGlance(win, payload)
  })
  bus.handle('fxk:glance:close', (e) => ({ ok: closeGlance(winOf(e)) }))
  // 网页内按空格触发：若来自 Glance 预览页自身则直接关闭预览；若来自普通页签且悬停链接则弹出轻预览
  bus.handle('fxk:glance:space-key', (e, { url } = {}) => {
    const sender = e?.sender
    if (!sender || sender.isDestroyed()) return { ok: false }
    // 先查是不是 Glance 预览页自己发来的空格：若正在预览且未在输入框，再按一次空格就关闭预览（悬停新链接可切换预览）
    for (const h of hosts.values()) {
      if (h.pageWc && !h.pageWc.isDestroyed() && h.pageWc.id === sender.id) {
        const u = String(url || '').trim()
        if (u && /^https?:\/\//i.test(u)) {
          return openGlance(h.win, { url: u, partition: h.partition, containerId: h.containerId, getManager })
        }
        return { ok: closeGlance(h.win), closed: true }
      }
    }
    const u = String(url || '').trim()
    const win = winOf(e) || BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows().find((w) => alive(w))
    if (!win) return { ok: false, error: 'no-window' }
    if (!u || !/^https?:\/\//i.test(u)) {
      if (hosts.get(win.id)) return { ok: closeGlance(win), closed: true }
      return { ok: false, ignored: true }
    }
    const manager = (() => { try { return getManager?.() || null } catch { return null } })()
    let containerId = null
    let partition = ''
    if (manager) {
      try {
        for (const c of manager.items?.values?.() || []) {
          for (const t of c.tabs?.values?.() || []) {
            if (manager.webContentsIdOf?.(t.id) === sender.id) {
              containerId = c.id
              partition = c.partition || ''
              break
            }
          }
          if (containerId) break
        }
        if (!containerId && manager.activeId) {
          const cur = manager.get?.(manager.activeId)
          if (cur) { containerId = cur.id; partition = cur.partition || '' }
        }
      } catch {}
    }
    return openGlance(win, { url: u, containerId, partition, sourceWcId: sender.id, getManager })
  })
  bus.handle('fxk:glance:promote', (e) => {
    const manager = (() => { try { return getManager?.() || null } catch { return null } })()
    return promoteGlance(winOf(e), manager)
  })
}
