/**
 * 轻量原生浮层宿主（popover-host）—— 彻底取代旧版 DOM 镜像克隆（overlay-bridge / overlay.js）。
 *
 * 设计原则：
 *  · 每个窗口只维护一个透明 WebContentsView，直接加载独立的 React 浮层入口（renderer-v2/popover.html）；
 *  · 不再从壳 DOM 克隆 innerHTML、不再跨进程回放 DOM 点击；
 *  · 浮层内的 React 组件（下载、收藏、主题、页内查找、地址栏补全、分组快捷入口）直接通过
 *    preload 调主进程 API，或发语义化 action 回壳层；
 *  · 打开时铺满内容区透明画布，点击浮层卡片外部或按 Esc 立即关闭，关闭时自动释放层级。
 */
import { BrowserWindow, WebContentsView } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as viewHost from './view-host.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const POPOVER_PRELOAD = path.join(__dirname, '../preload/popover-preload.cjs')
const POPOVER_HTML = path.join(__dirname, '../renderer-v2/popover.html')

/** win.id -> { win, view, wc, ready, visible, token, pendingOpen } */
const hosts = new Map()
let layerRegistered = false
let keyHookFn = null

function alive (w) {
  try { return !!w && !w.isDestroyed() } catch { return false }
}

function contentBounds (win) {
  try {
    const b = win.getContentBounds()
    return { x: 0, y: 0, width: Math.max(1, Math.round(b.width)), height: Math.max(1, Math.round(b.height)) }
  } catch {
    return { x: 0, y: 0, width: 1200, height: 800 }
  }
}

export function setKeyHook (fn) {
  keyHookFn = typeof fn === 'function' ? fn : null
}

function ensureLayerRegistered () {
  if (layerRegistered) return
  layerRegistered = true
  viewHost.registerLayer('overlay', (win) => {
    const h = win ? hosts.get(win.id) : null
    if (!h || !h.visible || !h.view) return null
    return h.view
  })
}

function ensureHost (win) {
  if (!alive(win)) return null
  const existing = hosts.get(win.id)
  if (existing && existing.wc && !existing.wc.isDestroyed()) return existing

  if (!fs.existsSync(POPOVER_HTML)) {
    console.warn('[popover-host] popover.html 不存在，请先构建前端：', POPOVER_HTML)
    return null
  }

  ensureLayerRegistered()

  const view = new WebContentsView({
    webPreferences: {
      preload: POPOVER_PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  })
  try { view.setBackgroundColor('#00000000') } catch {}

  const wc = view.webContents
  const host = {
    win,
    view,
    wc,
    ready: false,
    visible: false,
    token: null,
    pendingOpen: null,
    mode: 'full',
    bounds: null,
  }
  hosts.set(win.id, host)

  try {
    win.contentView.addChildView(view)
    view.setBounds({ x: 0, y: 0, width: 1, height: 1 })
    view.setVisible(false)
  } catch (e) {
    console.error('[popover-host] addChildView failed', e?.message)
  }

  if (keyHookFn) {
    try { keyHookFn(wc) } catch {}
  }

  wc.on('did-finish-load', () => {
    host.ready = true
    if (host.pendingOpen) {
      const p = host.pendingOpen
      host.pendingOpen = null
      sendOpen(host, p)
    }
  })

  wc.on('render-process-gone', () => {
    host.ready = false
    host.visible = false
    hosts.delete(win.id)
    try { if (alive(win)) win.webContents.send('fxk:popover:closed', { token: host.token, reason: 'crashed' }) } catch {}
  })

  const onResize = () => {
    if (!host.visible || !alive(win)) return
    if (host.mode === 'full') {
      try { view.setBounds(contentBounds(win)) } catch {}
    }
  }
  win.on('resize', onResize)
  win.on('closed', () => {
    hosts.delete(win.id)
    try { if (!wc.isDestroyed()) wc.destroy() } catch {}
  })

  wc.loadFile(POPOVER_HTML).catch((e) => console.error('[popover-host] loadFile failed', e?.message))
  return host
}

function sendOpen (host, payload) {
  if (!alive(host.win) || host.wc.isDestroyed()) return
  host.token = payload.token || null
  host.mode = payload.mode === 'rect' ? 'rect' : 'full'
  const b = (host.mode === 'rect' && payload.bounds) ? payload.bounds : contentBounds(host.win)
  host.bounds = b
  host.visible = true
  try {
    host.view.setBounds({
      x: Math.round(b.x || 0),
      y: Math.round(b.y || 0),
      width: Math.max(1, Math.round(b.width || 1)),
      height: Math.max(1, Math.round(b.height || 1)),
    })
    host.view.setVisible(true)
    viewHost.applyViewOrder(host.win)
    host.wc.send('fxk:popover:show', payload)
    if (payload.focus !== false) {
      try { host.wc.focus() } catch {}
    }
  } catch (e) {
    console.error('[popover-host] sendOpen failed', e?.message)
  }
}

export function openPopover (win, payload = {}) {
  const host = ensureHost(win)
  if (!host) return false
  if (host.ready) sendOpen(host, payload)
  else host.pendingOpen = payload
  return true
}

export function updatePopover (win, payload = {}) {
  const host = win ? hosts.get(win.id) : null
  if (!host || !host.visible || host.wc.isDestroyed()) return false
  if (payload.bounds && host.mode === 'rect') {
    const b = payload.bounds
    try {
      host.view.setBounds({
        x: Math.round(b.x || 0),
        y: Math.round(b.y || 0),
        width: Math.max(1, Math.round(b.width || 1)),
        height: Math.max(1, Math.round(b.height || 1)),
      })
    } catch {}
  }
  try { host.wc.send('fxk:popover:update', payload) } catch {}
  return true
}

export function closePopover (win, reason = 'shell') {
  const host = win ? hosts.get(win.id) : null
  if (!host) return false
  const prevToken = host.token
  host.visible = false
  host.token = null
  host.pendingOpen = null
  try { host.view.setVisible(false) } catch {}
  try { host.view.setBounds({ x: 0, y: 0, width: 1, height: 1 }) } catch {}
  try { if (!host.wc.isDestroyed()) host.wc.send('fxk:popover:hide') } catch {}
  try {
    if (alive(win)) win.webContents.send('fxk:popover:closed', { token: prevToken, reason })
  } catch {}
  return true
}

export function forwardEventToPopovers (channel, data) {
  for (const host of hosts.values()) {
    if (!host.wc || host.wc.isDestroyed()) continue
    try { host.wc.send(channel, data) } catch {}
  }
}

export function registerPopoverIpc ({ ipcMain, senderWin }) {
  ipcMain.handle('fxk:popover:open', (e, payload) => {
    const win = senderWin(e)
    return openPopover(win, payload || {})
  })
  ipcMain.on('fxk:popover:update', (e, payload) => {
    const win = senderWin(e)
    updatePopover(win, payload || {})
  })
  ipcMain.on('fxk:popover:close', (e, msg) => {
    // 可以由壳关闭，也可以由浮层自己点空白 / Esc 关闭
    let win = null
    for (const h of hosts.values()) {
      if (h.wc === e.sender) { win = h.win; break }
    }
    if (!win) win = senderWin(e)
    closePopover(win, (msg && msg.reason) || 'dismiss')
  })
  // 浮层触发语义动作回传主壳（如点击地址栏补全项、打开收藏编辑弹窗、打开历史页签）
  ipcMain.on('fxk:popover:action', (e, msg) => {
    let win = null
    for (const h of hosts.values()) {
      if (h.wc === e.sender) { win = h.win; break }
    }
    if (!win) win = senderWin(e)
    if (alive(win)) {
      try { win.webContents.send('fxk:popover:action', msg || {}) } catch {}
    }
  })
}
