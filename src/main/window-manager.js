/**
 * 窗口生命周期管理（主窗口 + 独立拖出窗口，从 index.js 拆出）。
 */
import { app, BrowserWindow, screen, webContents } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadWindowState, boundsFor, trackWindowState } from './window-state.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export function createWindowManager ({
  appName,
  isLegacyWebviewMode,
  testHidden,
  quiet,
  quietOffscreen,
  credPreloadPath,
  viewHost,
  sidebar,
  popoverHost,
  getManager,
  getPower,
  getGatewayInfo,
  getGateway,
  wcOf,
  hookZoomKeys,
  hookWheelZoom,
  hookCloseTabKey,
  hookAppKeys,
  sendAppKey,
}) {
  let mainWindow = null
  let windowStateTracker = null
  const detachedWindows = new Map()

  const shellHtmlPath = path.join(__dirname, '../renderer-v2/index.html')

  function getMainWindow () { return mainWindow }
  function getWindowStateTracker () { return windowStateTracker }

  function containerOfWindow (win) {
    if (!win) return null
    for (const [id, w] of detachedWindows) if (w === win) return id
    return null
  }

  function detachedContainerOf (w) { return containerOfWindow(w) }

  function senderWin (e) {
    try { return (e && BrowserWindow.fromWebContents(e.sender)) || mainWindow || null }
    catch { return mainWindow || null }
  }

  function nextContainerId (afterId) {
    const manager = getManager()
    const all = manager.list().filter((c) => !c.sleeping)
    const n = all.length
    if (!n) return null
    const i = all.findIndex((c) => c.id === afterId)
    for (let k = 1; k <= n; k++) {
      const c = all[(((i < 0 ? -1 : i) + k) % n + n) % n]
      if (c && c.id !== afterId && !detachedWindows.has(c.id)) return c.id
    }
    return null
  }

  function stateForWindow (win) {
    const manager = getManager()
    const snap = manager.snapshotState()
    if (!win) return snap
    const detached = () => [...detachedWindows.keys()].map((id) => ({ id, name: manager.get(id)?.name || id }))
    const cid = containerOfWindow(win)
    if (cid) {
      return { ...snap, activeId: cid, containers: snap.containers.filter((c) => c.id === cid), detachedIds: [], detached: detached() }
    }
    if (!detachedWindows.size) return snap
    const ids = new Set(detachedWindows.keys())
    const rest = snap.containers.filter((c) => !ids.has(c.id))
    const activeId = ids.has(snap.activeId) ? nextContainerId(snap.activeId) : snap.activeId
    return { ...snap, activeId, containers: rest, detachedIds: [...ids], detached: detached() }
  }

  function syncWindowTitles () {
    const manager = getManager()
    if (!manager) return
    for (const [cid, win] of detachedWindows) {
      if (!win || win.isDestroyed()) continue
      const name = manager.get(cid)?.name || cid
      const next = `${name} · ${appName}`
      try { if (win.getTitle() !== next) win.setTitle(next) } catch {}
    }
    if (mainWindow && !mainWindow.isDestroyed() && !quiet) {
      const activeCid = manager.activeId && !detachedWindows.has(manager.activeId)
        ? manager.activeId
        : nextContainerId(manager.activeId)
      const curName = activeCid ? manager.get(activeCid)?.name : ''
      const next = curName ? `${curName} · ${appName}` : appName
      try { if (mainWindow.getTitle() !== next) mainWindow.setTitle(next) } catch {}
    }
  }

  function broadcast () {
    syncWindowTitles()
    try { sidebar.syncRunStates?.() } catch {}
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue
      try { win.webContents.send('fxk:state', stateForWindow(win)) } catch {}
    }
    getGateway()?.notify?.()
  }

  function applyQuietMode (win) {
    if (!quiet || !win || win.isDestroyed()) return
    try { app.dock?.hide() } catch {}
    try { win.setTitle('[test] ' + appName) } catch {}
    try { win.setFocusable(false) } catch {}
    if (quietOffscreen) {
      try {
        const b = win.getBounds()
        win.setBounds({ x: -4000, y: -4000, width: b.width, height: b.height })
      } catch {}
    }
    try { win.showInactive() } catch {}
  }

  function applyShellHooks (win) {
    if (isLegacyWebviewMode()) {
      win.webContents.on('will-attach-webview', (_event, webPreferences) => {
        try {
          webPreferences.preload = credPreloadPath
          webPreferences.sandbox = false
          webPreferences.contextIsolation = true
          webPreferences.nodeIntegration = false
          webPreferences.nodeIntegrationInSubFrames = false
        } catch {}
      })
    }
    hookZoomKeys(win.webContents)
    hookWheelZoom(win.webContents, null)
    hookCloseTabKey(win.webContents)
    hookAppKeys(win.webContents, sendAppKey)
    if (popoverHost) {
      try { popoverHost.setKeyHook((wc) => hookAppKeys(wc, sendAppKey)) } catch {}
    }
  }

  function parkVisibleForWindows () {
    try {
      const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
      const allHidden = wins.length > 0 && wins.every((w) => w.isMinimized() || !w.isVisible())
      const manager = getManager()
      const power = getPower()
      const list = manager?.items?.values ? [...manager.items.values()] : []
      for (const c of list) {
        const tid = c && c.activeTabId
        if (!tid) continue
        try {
          if (allHidden) power?.park(tid, 'window')
          else power?.unpark(tid, { force: true })
        } catch {}
      }
    } catch {}
  }

  function installWindowParkHooks (win) {
    if (!win || win.isDestroyed() || win.__fxkParkHooked) return
    win.__fxkParkHooked = true
    for (const ev of ['minimize', 'restore', 'hide', 'show']) {
      try { win.on(ev, parkVisibleForWindows) } catch {}
    }
  }

  function isMainWindowFilled () {
    if (!mainWindow || mainWindow.isDestroyed()) return { fullScreen: false, filled: false }
    try {
      const fullScreen = !!mainWindow.isFullScreen()
      if (fullScreen) return { fullScreen: true, filled: true }
      if (mainWindow.isMaximized()) return { fullScreen: false, filled: true }
      const b = mainWindow.getBounds()
      const ma = screen.getDisplayMatching(b).workArea
      const filled = b.width >= ma.width * 0.92 && b.height >= ma.height * 0.92
      return { fullScreen: false, filled }
    } catch {
      return { fullScreen: false, filled: false }
    }
  }

  function detachedGeometry (point) {
    const px = Number.isFinite(point?.x) ? Math.round(point.x) : 0
    const py = Number.isFinite(point?.y) ? Math.round(point.y) : 0
    const area = screen.getDisplayNearestPoint({ x: px, y: py }).workArea
    const { fullScreen, filled } = isMainWindowFilled()
    // 主窗口处于全屏或铺满工作区状态时，拖到副屏的独立窗口也按目标屏幕自己的 workArea 铺满适配
    // （不同分辨率/尺寸的主副屏各自取自己屏幕的 workArea，不硬抄主屏像素尺寸）
    if (fullScreen || filled) {
      return {
        x: area.x,
        y: area.y,
        width: area.width,
        height: area.height,
        enterFullScreen: fullScreen,
      }
    }
    const base = (mainWindow && !mainWindow.isDestroyed()) ? mainWindow.getBounds() : null
    const prefW = base ? Math.min(base.width, area.width - 40) : Math.min(1280, area.width - 60)
    const prefH = base ? Math.min(base.height, area.height - 40) : Math.min(860, area.height - 60)
    const width = Math.max(720, Math.min(area.width - 16, Math.round(prefW)))
    const height = Math.max(520, Math.min(area.height - 16, Math.round(prefH)))
    const rawX = Number.isFinite(point?.x) ? point.x : ((base ? base.x : area.x) + 48)
    const rawY = Number.isFinite(point?.y) ? point.y : ((base ? base.y : area.y) + 48)
    const clamp = (v, min, max) => Math.min(Math.max(Math.round(v), min), max)
    return {
      x: clamp(rawX, area.x + 8, area.x + area.width - width - 8),
      y: clamp(rawY, area.y + 8, area.y + area.height - height - 8),
      width,
      height,
      enterFullScreen: false,
    }
  }

  async function captureContainerShot (containerId) {
    const c = getManager()?.get?.(containerId)
    if (!c) return null
    const t = c.activeTabId ? c.tabs?.get?.(c.activeTabId) : null
    const wc = t && wcOf(t.id)
    if (!wc) return null
    try {
      const img = await wc.capturePage()
      if (!img || img.isEmpty()) return null
      const size = img.getSize()
      if (!size.width) return null
      const small = size.width > 900 ? img.resize({ width: Math.round(size.width / 2) }) : img
      return small.toDataURL()
    } catch { return null }
  }

  function createWindow () {
    const saved = loadWindowState()
    const winIcon = path.join(__dirname, '../../assets/icon.png')
    const forceDisplayId = process.env.FXK_TEST_DISPLAY ? Number(process.env.FXK_TEST_DISPLAY) : null
    const { forcedDisplayId: _unused, ...geom } = boundsFor(saved, { forceDisplayId })
    const manager = getManager()

    mainWindow = new BrowserWindow({
      ...geom,
      ...(testHidden || quiet ? { show: false, skipTaskbar: true } : {}),
      minWidth: 960,
      minHeight: 620,
      backgroundColor: '#dbe6ec',
      title: quiet ? '[test] ' + appName : appName,
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      trafficLightPosition: { x: 14, y: 12 },
      ...(process.platform === 'darwin' ? {} : {
        autoHideMenuBar: true,
        ...(fs.existsSync(winIcon) ? { icon: winIcon } : {}),
      }),
      webPreferences: {
        preload: path.join(__dirname, '../preload/preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        webviewTag: isLegacyWebviewMode(),
        backgroundThrottling: false,
      },
    })

    if (!forceDisplayId) { try { mainWindow.setBounds(geom) } catch {} }
    if (!forceDisplayId && saved.maximized) { try { mainWindow.maximize() } catch {} }
    if (saved.fullScreen) { try { mainWindow.setFullScreen(true) } catch {} }
    if (saved.visibleOnAllWorkspaces) { try { mainWindow.setVisibleOnAllWorkspaces(true) } catch {} }

    applyShellHooks(mainWindow)
    windowStateTracker = trackWindowState(mainWindow, { log: console.log })
    manager.windowState = windowStateTracker

    if (quiet) {
      mainWindow.once('ready-to-show', () => {
        applyQuietMode(mainWindow)
        setTimeout(() => { if (!mainWindow.isDestroyed()) { try { mainWindow.setTitle('[test] ' + appName) } catch {} } }, 300)
      })
    }

    mainWindow.on('page-title-updated', (e) => { e.preventDefault() })
    mainWindow.loadFile(shellHtmlPath)
    manager.attachWindow(mainWindow)
    viewHost.setWindow(mainWindow)

    try {
      sidebar.init({
        createTab: (url) => {
          const cid = manager.activeId
          if (cid) try { manager.createTab(cid, url) } catch {}
        },
        currentTabUrl: () => {
          try {
            const c = manager.activeId ? manager.get(manager.activeId) : null
            return c?.tabs?.get?.(c.activeTabId)?.url || ''
          } catch { return '' }
        },
        activeTabId: () => {
          try { return (manager.activeId && manager.get(manager.activeId)?.activeTabId) || '' } catch { return '' }
        },
        hasTab: (tabId) => {
          try { return !!manager.findTab(String(tabId || '')) } catch { return true }
        },
        theme: () => {
          try {
            const s = manager.readSettings()
            return { mode: s.themeMode === 'dark' ? 'dark' : 'light', accent: s.themeAccent || 'edge' }
          } catch { return { mode: 'light', accent: 'edge' } }
        },
        hookAppKeys,
        sendAppKey: (name, win) => {
          try {
            const targetWin = (win && !win.isDestroyed()) ? win : mainWindow
            if (targetWin && !targetWin.isDestroyed()) {
              targetWin.webContents.send('fxk:shortcut:app', { name })
              return
            }
          } catch {}
          try { sendAppKey(name) } catch {}
        },
        focusMainContent: (win) => {
          try {
            const targetWin = (win && !win.isDestroyed()) ? win : mainWindow
            if (!targetWin || targetWin.isDestroyed()) return
            const mgr = getManager?.() || manager
            let cid = mgr?.activeId
            if (targetWin !== mainWindow) {
              for (const [dcid, dwin] of detachedWindows) {
                if (dwin === targetWin) { cid = dcid; break }
              }
            }
            const c = cid ? mgr?.get(cid) : null
            const tid = c?.activeTabId
            const wcId = tid ? mgr?.webContentsIdOf(tid) : null
            const wc = wcId ? webContents.fromId(wcId) : null
            if (wc && !wc.isDestroyed()) { wc.focus(); return }
            targetWin.webContents.focus()
          } catch {}
        },
      })
      sidebar.registerWindow(mainWindow)
    } catch (err) { console.warn('[sidebar] init failed', err && err.message) }

    manager.winFor = (cid) => detachedWindows.get(cid) || mainWindow
    manager.emit = broadcast

    mainWindow.webContents.on('console-message', (_e, level, message) => {
      if (level >= 2) console.log('[renderer]', message)
    })

    const wakeVisible = () => {
      const power = getPower()
      try { power?.refreshVisible?.() } catch {}
      setTimeout(() => {
        try {
          const tid = manager.get?.(manager.activeId)?.activeTabId
          if (tid) void power?.guardBlank?.(tid)
        } catch {}
      }, 900)
    }
    mainWindow.on('focus', () => { wakeVisible(); setTimeout(wakeVisible, 300) })
    mainWindow.on('show', wakeVisible)
    mainWindow.on('restore', () => { wakeVisible(); setTimeout(wakeVisible, 400) })
    mainWindow.webContents.on('render-process-gone', (_e, d) => {
      console.error('[renderer] gone', JSON.stringify(d))
    })

    mainWindow.webContents.on('did-finish-load', () => {
      broadcast()
      mainWindow.webContents.send('fxk:gateway', getGatewayInfo())
    })

    return mainWindow
  }

  function createDetachedWindow (containerId, point, shot, opts) {
    const manager = getManager()
    const c = manager?.get(containerId)
    if (!c) return null
    const existed = detachedWindows.get(containerId)
    if (existed && !existed.isDestroyed()) { existed.focus(); return existed }

    const winIcon = path.join(__dirname, '../../assets/icon.png')
    const { enterFullScreen, ...geom } = detachedGeometry(point)
    const win = new BrowserWindow({
      ...geom,
      minWidth: 640,
      minHeight: 460,
      backgroundColor: '#dbe6ec',
      title: (c.name || appName) + ' · ' + appName,
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      trafficLightPosition: { x: 14, y: 12 },
      ...(opts && opts.tearing ? { show: false, focusable: false } : {}),
      ...(process.platform === 'darwin' ? {} : {
        autoHideMenuBar: true,
        ...(fs.existsSync(winIcon) ? { icon: winIcon } : {}),
      }),
      webPreferences: {
        preload: path.join(__dirname, '../preload/preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        webviewTag: isLegacyWebviewMode(),
        backgroundThrottling: false,
        additionalArguments: ['--fxk-detached=' + containerId],
      },
    })

    detachedWindows.set(containerId, win)
    // 防止 index.html 的 <title>Strata</title> 覆盖独立窗口标题，保证 macOS Dock 能清晰区分容器
    win.on('page-title-updated', (e) => { e.preventDefault() })
    if (enterFullScreen && !(opts && opts.tearing)) {
      win.once('ready-to-show', () => {
        try { if (!win.isDestroyed()) win.setFullScreen(true) } catch {}
      })
    }
    applyShellHooks(win)
    try { sidebar.registerWindow(win) } catch (err) { console.warn('[sidebar] detached register failed', err && err.message) }

    win.loadFile(shellHtmlPath, { query: { detached: containerId } })

    const repaintDetached = () => {
      if (!win || win.isDestroyed()) return
      try {
        const tid = manager.get(containerId)?.activeTabId
        if (tid) {
          const power = getPower()
          power?.unpark?.(tid, { force: true })
          power?.refresh?.(tid)
        }
      } catch {}
      try { void win.webContents.executeJavaScript('window.dispatchEvent(new Event("resize"))') } catch {}
    }

    const moveViewsInto = (o = {}) => {
      if (!win || win.isDestroyed()) return 0
      if (win.__fxkViewsMoved && !o.force) return 0
      win.__fxkViewsMoved = true
      let moved = 0
      try { moved = viewHost.detachToWindow(containerId, win, { fill: !!o.fill }) || 0 } catch {}
      try { for (const t of (manager.get(containerId)?.tabs || new Map()).values()) manager.viewRects.delete(t.id) } catch {}
      setTimeout(repaintDetached, 120)
      return moved
    }
    win.__fxkMoveViews = moveViewsInto

    for (const ev of ['enter-full-screen', 'leave-full-screen', 'focus', 'show']) {
      win.on(ev, () => setTimeout(repaintDetached, 150))
    }

    win.webContents.on('did-finish-load', () => {
      win.__fxkShellReady = true
      syncWindowTitles()
      try { win.webContents.send('fxk:state', stateForWindow(win)) } catch {}
      if (shot) { try { win.webContents.send('fxk:detach-shot', shot) } catch {} }
      setTimeout(moveViewsInto, 900)
    })

    win.on('close', () => {
      if (win.__fxkViewsBack) return
      win.__fxkViewsBack = true
      try { viewHost.reattachToMain(containerId) } catch {}
    })

    win.on('closed', () => {
      if (detachedWindows.get(containerId) === win) detachedWindows.delete(containerId)
      try { viewHost.reattachToMain(containerId) } catch {}
      try { for (const t of (manager?.get?.(containerId)?.tabs || new Map()).values()) manager.viewRects.delete(t.id) } catch {}
      if (manager?.get?.(containerId)) {
        try { manager.activateContainer(containerId) } catch {}
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore()
            if (!testHidden) { mainWindow.show(); mainWindow.focus() }
          }
        } catch {}
      } else {
        try { viewHost.destroyByContainer(containerId) } catch {}
      }
      broadcast()
    })
    return win
  }

  return {
    getMainWindow,
    getWindowStateTracker,
    detachedWindows,
    detachedContainerOf,
    senderWin,
    nextContainerId,
    stateForWindow,
    broadcast,
    installWindowParkHooks,
    captureContainerShot,
    createWindow,
    createDetachedWindow,
  }
}
