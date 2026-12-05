/**
 * WebContentsView 页面承载 IPC（从 index.js 拆出）。
 */
import { BrowserWindow, webContents } from 'electron'
import { isShellSender, rejectNonShellIpc } from './sender-guard.js'
import { isInternalErrorUrl, extractErrorTargetUrl } from '../../shared/url-input.js'

export function registerViewsIpc ({
  ipcMain,
  viewHost,
  sidebar,
  getManager,
  getPower,
  getMainWindow,
  senderWin,
  detachedContainerOf,
  credPreloadPath,
  hookZoomKeys,
  hookWheelZoom,
  hookCloseTabKey,
  hookAppKeys,
  hookHistory,
  sendAppKey,
  attachGuestHandlers,
  isLegacyWebviewMode,
}) {
  // 给主进程新建的每个 WebContentsView 挂载完整业务能力
  viewHost.setAttachHandlers((wc, tabId) => {
    const manager = getManager()
    const power = getPower()
    try { manager.registerWebview(tabId, wc.id) } catch {}
    try { power?.touch(tabId) } catch {}
    try {
      const z = manager.tabZoom(tabId)
      if (z && z !== 1) wc.setZoomFactor(z)
    } catch {}
    hookZoomKeys(wc)
    hookWheelZoom(wc, () => tabId)
    hookCloseTabKey(wc)
    hookAppKeys(wc, sendAppKey)
    hookHistory(wc, tabId)
    attachGuestHandlers(wc, tabId)
    try {
      const wid = wc.id
      wc.once('destroyed', () => {
        try { getManager()?.forgetWebview(tabId, wid) } catch {}
        try { getPower()?.forget?.(tabId) } catch {}
      })
    } catch {}
  })

  ipcMain.handle('fxk:webview:register', (_e, { tabId, webContentsId }) => {
    const manager = getManager()
    manager.registerWebview(tabId, webContentsId)
    getPower()?.touch(tabId)
    const wc = webContents.fromId(webContentsId)
    if (!wc || wc.isDestroyed()) return false
    try {
      const z = manager.tabZoom(tabId)
      if (z && z !== 1) wc.setZoomFactor(z)
    } catch {}
    hookZoomKeys(wc)
    hookWheelZoom(wc, () => tabId)
    hookCloseTabKey(wc)
    hookAppKeys(wc, sendAppKey)
    hookHistory(wc, tabId)
    attachGuestHandlers(wc, tabId)
    return true
  })

  ipcMain.handle('fxk:webview:forget', (_e, { tabId, webContentsId }) => {
    const manager = getManager()
    if (webContentsId != null && manager.tabWc.get(tabId) !== webContentsId) return { ok: false }
    manager.forgetWebview(tabId, webContentsId)
    try { getPower()?.forget?.(tabId) } catch {}
    try { manager.viewRects.delete(tabId) } catch {}
    return { ok: true }
  })

  ipcMain.handle('fxk:view:rect', (e, { tabId, rect }) => {
    const w = senderWin(e)
    if (!w || w === getMainWindow()) getManager().setViewRect(tabId, rect)
    try { viewHost.setBounds(tabId, rect, w) } catch {}
    return true
  })

  ipcMain.handle('fxk:views:create', (e, opts) => {
    const tabId = opts && opts.tabId
    if (!tabId) return null
    const manager = getManager()
    const found = manager.findTab?.(tabId)
    const created = viewHost.createView({
      tabId,
      containerId: (opts && opts.containerId) || found?.container?.id || null,
      partition: found?.container?.partition || (opts && opts.partition),
      url: (opts && opts.url) || found?.tab?.url || 'about:blank',
      preloadPath: credPreloadPath,
      zoom: (opts && opts.zoom) || manager.tabZoom?.(tabId) || null,
      borderRadius: Number.isFinite(opts?.borderRadius) ? opts.borderRadius : 10,
      hostWin: isLegacyWebviewMode() ? undefined : senderWin(e),
    })
    return created
  })

  ipcMain.on('fxk:views:bounds', (e, { tabId, rect }) => {
    const w = senderWin(e)
    if (!w || w === getMainWindow()) {
      try { getManager().setViewRect(tabId, rect) } catch {}
    }
    try { viewHost.setBounds(tabId, rect, w) } catch {}
  })

  ipcMain.on('fxk:views:visible', (e, { tabId, on }) => {
    const visible = !!on
    const power = getPower()
    try {
      if (visible) {
        viewHost.setVisible(tabId, true, senderWin(e))
        try { power?.unpark(tabId, { force: true }) } catch {}
      } else {
        try { power?.park(tabId, 'hidden') } catch {}
        viewHost.setVisible(tabId, false, senderWin(e))
      }
    } catch {}
  })

  ipcMain.handle('fxk:views:ready', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (!w || w.isDestroyed()) return false
    const cid = detachedContainerOf(w)
    if (!cid) return false
    if (w.__fxkViewsMoved) return true
    let moved = 0
    if (typeof w.__fxkMoveViews === 'function') moved = w.__fxkMoveViews() || 0
    else { w.__fxkViewsMoved = true; try { moved = viewHost.detachToWindow(cid, w) || 0 } catch {} }
    console.log('[detach] 壳就绪，搬入视图', cid, 'views=' + moved, 'win=' + w.id)
    return true
  })

  ipcMain.on('fxk:views:destroy', (e, { tabId }) => {
    const manager = getManager()
    try {
      const wcId = viewHost.webContentsIdOf(tabId)
      if (wcId != null) {
        manager.forgetWebview(tabId, wcId)
        try { getPower()?.forget?.(tabId) } catch {}
        try { manager.viewRects.delete(tabId) } catch {}
      }
    } catch {}
    try { viewHost.destroy(tabId, senderWin(e)) } catch {}
  })

  ipcMain.on('fxk:views:release', (_e, { tabId }) => {
    try { console.log('[detach] 壳放手视图（保留 webContents）', tabId) } catch {}
  })

  ipcMain.on('fxk:views:load', (_e, { tabId, url }) => {
    try {
      const power = getPower()
      try { power?.unpark?.(tabId, { force: false }) } catch {}
      try { if (power?.isFrozen?.(tabId)) void power.thaw(tabId, { force: false }) } catch {}
      viewHost.loadURL(tabId, url)
    } catch {}
  })
  ipcMain.on('fxk:views:reload', (_e, { tabId }) => {
    try {
      const manager = getManager()
      const found = manager.findTab?.(tabId)
      const rawCur = viewHost.getURL(tabId)
      const errOrigin = isInternalErrorUrl(rawCur) ? (extractErrorTargetUrl(rawCur) || found?.tab?.url || '') : ''
      const mapped = found ? manager.reviveUrlFor?.(errOrigin || found.tab?.url || rawCur) : ''
      viewHost.reload(tabId, mapped || errOrigin || undefined)
    } catch {}
  })
  ipcMain.on('fxk:views:focus', (_e, { tabId }) => {
    try { const entry = viewHost.get(tabId); entry?.wc?.focus() } catch {}
  })
  ipcMain.handle('fxk:views:eval', async (_e, { tabId, code, userGesture }) => {
    const entry = viewHost.get(tabId)
    if (!entry || entry.wc.isDestroyed()) return null
    try { return await entry.wc.executeJavaScript(String(code || 'null'), !!userGesture) } catch { return null }
  })
  ipcMain.on('fxk:views:find', (_e, { tabId, text, opts }) => {
    try {
      const entry = viewHost.get(tabId)
      if (!entry || entry.wc.isDestroyed() || !text) return
      entry.wc.findInPage(String(text), opts || undefined)
    } catch {}
  })
  ipcMain.on('fxk:views:stopfind', (e, { tabId, action } = {}) => {
    if (!isShellSender(e && e.sender)) { rejectNonShellIpc('fxk:views:stopfind', e); return }
    try {
      const entry = viewHost.get(tabId)
      if (!entry || entry.wc.isDestroyed()) return
      entry.wc.stopFindInPage(action || 'clearSelection')
    } catch {}
  })
  ipcMain.on('fxk:views:hide', (e, { on }) => { try { viewHost.setVisibleAll(!on, senderWin(e)) } catch {} })
  ipcMain.handle('fxk:views:capture', (e) => viewHost.captureVisible(senderWin(e)))
  ipcMain.on('fxk:views:stop', (e, { tabId } = {}) => {
    if (!isShellSender(e && e.sender)) { rejectNonShellIpc('fxk:views:stop', e); return }
    try {
      const entry = tabId ? viewHost.get(tabId) : null
      if (!entry || entry.wc.isDestroyed()) return
      try { if (getPower()?.isFrozen?.(tabId)) getPower().thaw(tabId) } catch {}
      entry.wc.stop()
    } catch {}
  })
  ipcMain.handle('fxk:views:navstate', (e, { tabId } = {}) => {
    if (!isShellSender(e && e.sender)) {
      rejectNonShellIpc('fxk:views:navstate', e)
      return { rejected: true, canBack: false, canForward: false, loading: false }
    }
    const entry = tabId ? viewHost.get(tabId) : null
    if (!entry || entry.wc.isDestroyed()) return { canBack: false, canForward: false, loading: false }
    try {
      const h = entry.wc.navigationHistory
      return {
        canBack: !!h.canGoBack(),
        canForward: !!h.canGoForward(),
        loading: !!entry.wc.isLoading(),
      }
    } catch { return { canBack: false, canForward: false, loading: false } }
  })
}
