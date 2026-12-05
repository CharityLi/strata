/**
 * Fx Browser 主进程入口（v2 精简编排版）。
 *
 * 原 2,532 行上帝文件已拆分为：
 *   window-manager.js / guest-handlers.js / zoom-keys.js / menu.js /
 *   external-urls.js / native-menu.js / popover-host.js / clipboard-file.js /
 *   ipc/{container,views,cred,download,settings,find,library,system,userscript}-ipc.js
 */
import { app, BrowserWindow, ipcMain, Menu, shell, session, globalShortcut, webContents, dialog } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import util from 'node:util'
import dns from 'node:dns'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { ContainerManager, DEFAULT_UA } from './container-manager.js'
import { startGateway } from './agent/gateway.js'
import { installDebuggerAutoDetectHook } from './agent/auto-detect.js'
import { startDevFixtures } from './devfixtures.js'
import { createPowerManager } from './power.js'
import { getAppMemoryStats } from './mem-footprint.js'
import { hookAppKeys, setFindOpen, setEditorFocus, setEditorFindMode, getEditorFindMode } from './app-keys.js'
import { createTaskRunner } from './downloader/tasks.js'
import * as userscripts from './userscripts.js'
import { registerUserscriptIpc } from './ipc/userscript-ipc.js'
import { registerLibraryIpc } from './ipc/library-ipc.js'
import { registerFindIpc } from './ipc/find-ipc.js'
import { registerSystemIpc } from './ipc/system-ipc.js'
import { registerContainerIpc } from './ipc/container-ipc.js'
import { registerViewsIpc } from './ipc/views-ipc.js'
import { registerCredIpc } from './ipc/cred-ipc.js'
import { registerDownloadIpc } from './ipc/download-ipc.js'
import { registerSettingsIpc } from './ipc/settings-ipc.js'
import { registerSiteFixIpc } from './site-fixes.js'
import { setGoogleAuthUaHooks } from './container/ua.js'
import { installWebRtcPolicyHook } from './webrtc-policy.js'
import { installRegionProfileHook } from './region-profile.js'
import { setTabParked } from './media-control.js'
import { LoginManager } from './login-manager.js'
import { Favorites } from './favorites.js'
import { History } from './history.js'
import { createWorkspaceStore } from './workspaces.js'
import { createScope } from './scope.js'
import { createDownloadService, onWillDownload } from './downloads/service.js'
import * as viewHost from './view-host.js'
import * as sidebar from './sidebar.js'
import * as popoverHost from './popover-host.js'
import * as glanceHost from './glance-host.js'
import { registerNativeMenuIpc } from './native-menu.js'
import { createZoomAndKeys } from './zoom-keys.js'
import { createExternalUrlHandler } from './external-urls.js'
import { createGuestHandlers } from './guest-handlers.js'
import { createMenuBuilder } from './menu.js'
import { createWindowManager } from './window-manager.js'

export { __setCopyFileExec } from './clipboard-file.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const APP_NAME = 'Strata'
const CRED_PRELOAD_PATH = path.join(__dirname, '../preload/webview-preload.cjs')
const CRED_PRELOAD_URL = pathToFileURL(CRED_PRELOAD_PATH).toString()

const isLegacyWebviewMode = () => String(process.env.FXK_VIEWS || '').toLowerCase() === 'webview'
const TEST_HIDDEN = process.env.FXK_TEST_HIDDEN === '1'
const QUIET = process.env.FXB_QUIET === '1' || process.env.FXK_QUIET === '1'
const QUIET_OFFSCREEN = QUIET && (process.env.FXB_QUIET_OFFSCREEN === '1' || process.env.FXK_QUIET_OFFSCREEN === '1')

const USCRIPT_CATALOG = [
  {
    id: 'linkswift',
    name: 'LinkSwift',
    desc: '九大网盘直链解析：百度 / 阿里 / 夸克 / 123 / 迅雷 / 天翼 / 移动 / UC / 光鸭',
    license: 'AGPL-3.0',
    url: 'https://raw.githubusercontent.com/hmjz100/LinkSwift/dev/%EF%BC%88%E6%94%B9%EF%BC%89%E7%BD%91%E7%9B%98%E7%9B%B4%E9%93%BE%E4%B8%8B%E8%BD%BD%E5%8A%A9%E6%89%8B.user.js',
    mirror: 'https://github.com/hmjz100/LinkSwift/releases/latest/download/v1.1.3.user.js',
  },
]

// 启动前 Chromium 开关与网络策略
try { app.commandLine.appendSwitch('password-store', 'basic') } catch {}
// WebRTC 泄露封堵走 Electron 原生内核级策略（webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')），
// 通过 app.on('web-contents-created') 全局生效（覆盖主框架与所有 iframe），见 src/main/webrtc-policy.js。
installWebRtcPolicyHook(app, webContents)
// 容器级地区环境（Accept-Language / CDP 时区、Locale、定位）全局钩子，见 src/main/region-profile.js。
installRegionProfileHook(app, webContents)
try { app.commandLine.appendSwitch('enable-features', 'WebAuthenticationCable,WebAuthenticationAmbientSignin') } catch {}
// 限制每个独立 Partition 的磁盘缓存与媒体缓存上限（默认无上限会导致多容器膨胀到 7GB+）
try { app.commandLine.appendSwitch('disk-cache-size', String(100 * 1024 * 1024)) } catch {}
try { app.commandLine.appendSwitch('media-cache-size', String(50 * 1024 * 1024)) } catch {}
try { dns.setDefaultResultOrder('ipv4first') } catch {}

app.setName(APP_NAME)
app.userAgentFallback = DEFAULT_UA

// 数据目录兼容与迁移优先顺序：Strata（已迁移新目录） → Fx Browser → FXK MultiContainer；FXB_USER_DATA 优先（隔离测试用）
try {
  const appData = app.getPath('appData')
  const strataDir = path.join(appData, 'Strata')
  const fxDir = path.join(appData, 'Fx Browser')
  const legacyDir = path.join(appData, 'FXK MultiContainer')
  if (fs.existsSync(path.join(strataDir, 'containers.json'))) {
    app.setPath('userData', strataDir)
  } else if (fs.existsSync(path.join(fxDir, 'containers.json'))) {
    app.setPath('userData', fxDir)
  } else if (fs.existsSync(path.join(legacyDir, 'containers.json'))) {
    app.setPath('userData', legacyDir)
  } else {
    app.setPath('userData', strataDir)
  }
} catch {}
try {
  const override = process.env.FXB_USER_DATA
  if (override) {
    fs.mkdirSync(override, { recursive: true })
    app.setPath('userData', override)
  }
} catch {}

if (process.env.FXB_WEBAUTHN !== '0') {
  try {
    const keychainAccessGroup = process.env.FXB_WEBAUTHN_KEYCHAIN_GROUP || 'com.fxbrowser.app.webauthn'
    app.configureWebAuthn({ touchID: { keychainAccessGroup } })
  } catch {}
}

// 日志重定向到 userData/app.log
try {
  const stream = fs.createWriteStream(path.join(app.getPath('userData'), 'app.log'), { flags: 'a' })
  const wrap = (fn) => (...args) => {
    const line = util.format(...args)
    stream.write(new Date().toISOString() + ' ' + line + '\n')
    fn(line)
  }
  console.log = wrap(console.log.bind(console))
  console.error = wrap(console.error.bind(console))
} catch {}

// 运行时状态引用
let manager = null
let gateway = null
let gatewayCtrl = null
let gatewayInfo = { port: null, token: null }
let power = null
let login = null
let favorites = null
let historyStore = null
let workspaces = null
const pendingSearch = new Map()

const { scopeKind, scopeCid, containerIdOfSession } = createScope({ getManager: () => manager, session })

function wcOf (tabId) {
  const id = manager?.webContentsIdOf?.(tabId)
  if (!id) return null
  const wc = webContents.fromId(id)
  return wc && !wc.isDestroyed() ? wc : null
}

function activeTabOf (containerId) {
  const c = manager?.get?.(containerId)
  return c ? (c.tabs.get(c.activeTabId) || null) : null
}

// 1. 缩放与快捷键
const zoomKeys = createZoomAndKeys({
  getMainWindow: () => winMgr.getMainWindow(),
  getManager: () => manager,
  ipcMain,
  setFindOpen,
  setEditorFocus,
})

/**
 * app-keys 回调包装（F3）：侧栏相关的两个动作在主进程直接执行，不绕渲染层。
 * 为什么：侧栏的「上次站点 / 第 N 个站点」状态只存在主进程（sidebar.js），
 * 转一圈到壳再回来既慢又会在焦点位于网页时丢事件；其余动作照旧 send 给壳。
 */
function hookAppKeysWithSidebar (wc, send, explicitWin = null) {
  hookAppKeys(wc, (name) => {
    try {
      if (name === 'sidebar-toggle-last' || /^sidebar-site-[1-9]$/.test(String(name || ''))) {
        let win = (explicitWin && !explicitWin.isDestroyed()) ? explicitWin : null
        if (!win) { try { win = BrowserWindow.fromWebContents(wc) } catch {} }
        if (!win) { try { win = wc.getOwnerBrowserWindow?.() || null } catch {} }
        if (!win || win.isDestroyed()) win = winMgr.getMainWindow()
        if (name === 'sidebar-toggle-last') sidebar.toggleLastSite?.(win)
        else sidebar.toggleSiteByIndex?.(win, Number(String(name).slice('sidebar-site-'.length)) - 1)
        return
      }
    } catch (e) { console.warn('[app-keys] 侧栏快捷键失败', e?.message) }
    try { send(name) } catch {}
  })
}

// 2. 窗口管理器
const winMgr = createWindowManager({
  appName: APP_NAME,
  isLegacyWebviewMode,
  testHidden: TEST_HIDDEN,
  quiet: QUIET,
  quietOffscreen: QUIET_OFFSCREEN,
  credPreloadPath: CRED_PRELOAD_PATH,
  viewHost,
  sidebar,
  popoverHost,
  getManager: () => manager,
  getPower: () => power,
  getGatewayInfo: () => gatewayInfo,
  getGateway: () => gateway,
  wcOf,
  hookZoomKeys: zoomKeys.hookZoomKeys,
  hookWheelZoom: zoomKeys.hookWheelZoom,
  hookCloseTabKey: zoomKeys.hookCloseTabKey,
  hookAppKeys: hookAppKeysWithSidebar,
  sendAppKey: zoomKeys.sendAppKey,
})

// 3. 下载服务（内部推送统一转发到主窗、独立窗及浮层视图，确保下载浮层实时刷新）
const downloadService = createDownloadService({
  app, path, fs, shell, ipcMain, createTaskRunner,
  getManager: () => manager,
  getWindow: () => winMgr.getMainWindow(),
  onPush: (payload) => {
    const mainWin = winMgr.getMainWindow()
    for (const w of BrowserWindow.getAllWindows()) {
      if (w !== mainWin && !w.isDestroyed()) {
        try { w.webContents.send('fxk:downloads', payload) } catch {}
      }
    }
    try { popoverHost.forwardEventToPopovers('fxk:downloads', payload) } catch {}
  },
  scopeCid,
  containerIdOfSession,
})

// 4. 网页内容挂钩与外部链接接管
const guestHandlers = createGuestHandlers({
  getManager: () => manager,
  getPower: () => power,
  getLogin: () => login,
  getHistory: () => historyStore,
  getMainWindow: () => winMgr.getMainWindow(),
  isDownloadUrl: downloadService.isDownloadUrl,
  pendingSearch,
  applyZoomTo: zoomKeys.applyZoomTo,
  broadcast: winMgr.broadcast,
  onPageInteract: (_wc, tabId, reason) => {
    try {
      const hostWin = viewHost.hostWindowOf(tabId) || winMgr.getMainWindow()
      sidebar.collapseIfOpen(hostWin, { fromFocus: reason === 'focus' })
    } catch {}
  },
})
onWillDownload(guestHandlers.closeTempDownloadTab)
app.on('session-created', (ses) => { try { downloadService.attachDownloads(ses) } catch {} })

const externalUrls = createExternalUrlHandler({
  getManager: () => manager,
  getMainWindow: () => winMgr.getMainWindow(),
  testHidden: TEST_HIDDEN,
})
app.on('open-url', (event, url) => { event.preventDefault(); externalUrls.handleExternalUrl(url) })

userscripts.setNotifier((payload) => {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) { try { w.webContents.send('fxk:us:notify', payload) } catch {} }
  }
})

// 5. 菜单构建器
const menuBuilder = createMenuBuilder({
  appName: APP_NAME,
  getMainWindow: () => winMgr.getMainWindow(),
  getManager: () => manager,
  getLogin: () => login,
  getWindowStateTracker: () => winMgr.getWindowStateTracker(),
  sidebar,
  applyZoom: zoomKeys.applyZoom,
  sendAppKey: zoomKeys.sendAppKey,
})

function registerAllIpc () {
  registerNativeMenuIpc({ ipcMain })
  popoverHost.registerPopoverIpc({ ipcMain, senderWin: winMgr.senderWin })
  // 轻预览（F4）：fxk:glance:open / close / promote
  glanceHost.registerGlanceIpc({ ipcMain, senderWin: winMgr.senderWin, getManager: () => manager })

  registerContainerIpc({
    ipcMain,
    getManager: () => manager,
    getPower: () => power,
    getMainWindow: () => winMgr.getMainWindow(),
    getWindowStateTracker: () => winMgr.getWindowStateTracker(),
    detachedWindows: winMgr.detachedWindows,
    stateForWindow: winMgr.stateForWindow,
    nextContainerId: winMgr.nextContainerId,
    captureContainerShot: winMgr.captureContainerShot,
    createDetachedWindow: winMgr.createDetachedWindow,
    wcOf,
    activeTabOf,
    pendingSearch,
    broadcast: winMgr.broadcast,
    viewHost,
    senderWin: winMgr.senderWin,
    credPreloadPath: CRED_PRELOAD_PATH,
  })

  registerViewsIpc({
    ipcMain,
    viewHost,
    sidebar,
    getManager: () => manager,
    getPower: () => power,
    getMainWindow: () => winMgr.getMainWindow(),
    senderWin: winMgr.senderWin,
    detachedContainerOf: winMgr.detachedContainerOf,
    credPreloadPath: CRED_PRELOAD_PATH,
    hookZoomKeys: zoomKeys.hookZoomKeys,
    hookWheelZoom: zoomKeys.hookWheelZoom,
    hookCloseTabKey: zoomKeys.hookCloseTabKey,
    hookAppKeys: hookAppKeysWithSidebar,
    hookHistory: guestHandlers.hookHistory,
    sendAppKey: zoomKeys.sendAppKey,
    attachGuestHandlers: guestHandlers.attachGuestHandlers,
    isLegacyWebviewMode,
  })

  registerCredIpc({
    ipcMain,
    getManager: () => manager,
    getLogin: () => login,
    wcOf,
    credPreloadUrl: CRED_PRELOAD_URL,
  })

  registerDownloadIpc({ ipcMain, downloadService, scopeCid, getMainWindow: () => winMgr.getMainWindow() })

  registerSettingsIpc({
    ipcMain,
    getManager: () => manager,
    getPower: () => power,
    getFavorites: () => favorites,
    getWorkspaces: () => workspaces,
    getMainWindow: () => winMgr.getMainWindow(),
    sidebar,
    scopeCid,
    pushDownloads: downloadService.pushDownloads,
    setEditorFindMode,
    applyZoom: zoomKeys.applyZoom,
    applyZoomTo: zoomKeys.applyZoomTo,
    wheelIpcAt: zoomKeys.wheelIpcAt,
    viewHost,
  })

  // 页内查找结果同步推给主壳和浮层视图
  const findTargetWin = () => ({
    isDestroyed: () => { const w = winMgr.getMainWindow(); return !w || w.isDestroyed() },
    webContents: {
      send: (ch, data) => {
        try { winMgr.getMainWindow()?.webContents.send(ch, data) } catch {}
        try { popoverHost.forwardEventToPopovers(ch, data) } catch {}
      },
    },
  })
  registerFindIpc({ ipcMain, webContents, getWindow: findTargetWin, editorFindMode: getEditorFindMode, viewHost, getManager: () => manager })

  const ownerOfWc = (wc) => {
    try {
      const tabId = manager.tabIdOfWebContents(wc.id)
      if (!tabId) return null
      const got = manager.findTab(tabId)
      return { tabId, containerId: got?.container?.id || null }
    } catch { return null }
  }
  const isGoogleAuthFirefoxEnabled = () => {
    try { return manager?.readSettings?.().googleAuthFirefoxUa !== false } catch { return false }
  }
  // 「适用视图」判据：主窗口内嵌标签页 + 主窗口右侧栏里的站点页，共用同一个开关 googleAuthFirefoxUa。
  // 独立窗口两边都不命中（view-host 只认 kind==='main'，侧栏只挂在主窗口），所以天然不适用。
  const isGoogleAuthTargetWc = (wcId) => {
    if (!wcId) return false
    try { if (viewHost.isEmbeddedMainTabWc(wcId)) return true } catch {}
    try { return sidebar.isSidebarSiteWc(wcId) } catch { return false }
  }
  setGoogleAuthUaHooks({
    isEnabled: isGoogleAuthFirefoxEnabled,
    isEmbeddedMainTabWc: isGoogleAuthTargetWc,
  })
  registerSiteFixIpc({
    ipcMain,
    isGoogleAuthFirefoxEnabled,
    isEmbeddedMainTabWc: isGoogleAuthTargetWc,
  })
  registerUserscriptIpc({
    ipcMain, userscripts, webContents, getWindow: () => winMgr.getMainWindow(), manager, dialog, app, fs,
    catalog: USCRIPT_CATALOG, dlRunner: downloadService.runner, scopeCid, ownerOfWc, pushDownloads: downloadService.pushDownloads,
  })
  registerLibraryIpc({
    ipcMain, dialog, fs, app, scopeCid, scopeKind,
    getFavorites: () => favorites, getHistory: () => historyStore,
    getWindow: () => winMgr.getMainWindow(), getGateway: () => gateway,
  })
  registerSystemIpc({ ipcMain, app, getPower: () => power, getManager: () => manager, getGateway: () => gatewayCtrl, getGatewayInfo: () => gatewayInfo })
}

// 单实例锁：隔离测试目录允许独立启动（避免和真实运行中的 Fx Browser.app 撞锁！）
const useSingleLock = !process.env.FXB_USER_DATA
const gotLock = useSingleLock ? app.requestSingleInstanceLock() : true
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    const url = (argv || []).find((a) => /^https?:\/\//i.test(String(a)))
    if (url) externalUrls.handleExternalUrl(url)
    const w = winMgr.getMainWindow()
    if (w && !w.isDestroyed()) {
      if (w.isMinimized()) w.restore()
      w.focus()
    }
  })

  app.whenReady().then(async () => {
    if (process.platform === 'win32') { try { app.setAppUserModelId('com.fxbrowser.win') } catch {} }
    if (TEST_HIDDEN) { try { app.dock?.hide() } catch {} }
    Menu.setApplicationMenu(menuBuilder.buildMenu())

    manager = new ContainerManager()
    manager.bootstrap()
    // 底层 CDP 自动检测：任意通道的控制命令都会点亮对应页签的接管光效（地区覆写与 DevTools 除外）
    installDebuggerAutoDetectHook(app, webContents, manager)
    try { setEditorFindMode(manager.readSettings().editorFind) } catch {}
    try { userscripts.loadIndex() } catch {}

    registerAllIpc()

    const mainWindow = winMgr.createWindow()

    power = createPowerManager(manager, {
      onRecycle: (tabId) => {
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.isDestroyed()) { try { w.webContents.send('fxk:view:recycle', tabId) } catch {} }
        }
      },
      onParkChange: (tabId, parked) => {
        try { setTabParked(manager, tabId, parked) } catch {}
      },
      isFreezeBlocked: () => {
        try {
          if (downloadService.list.some((d) => d.state === 'progressing' && !d.paused)) return 'download'
        } catch {}
        return ''
      },
      getMemoryStats: () => getAppMemoryStats({ app, viewHost }),
      getLiveViews: () => {
        const out = []
        for (const e of viewHost.list()) {
          if (!e || !e.wc || e.wc.isDestroyed()) continue
          let pid = 0
          try { pid = e.wc.getOSProcessId ? e.wc.getOSProcessId() : e.wc.getProcessId() } catch {}
          out.push({ tabId: e.tabId, containerId: e.containerId, pid, visible: !!e.visible })
        }
        return out
      },
    })
    manager.power = power
    power.start()

    try {
      app.on('browser-window-created', (_e, win) => winMgr.installWindowParkHooks(win))
      for (const w of BrowserWindow.getAllWindows()) winMgr.installWindowParkHooks(w)
    } catch {}

    favorites = new Favorites({ dir: app.getPath('userData'), log: console.log })
    historyStore = new History({ dir: app.getPath('userData'), limit: 5000, log: console.log })
    workspaces = createWorkspaceStore(manager, { file: path.join(app.getPath('userData'), 'workspaces.json'), log: console.log })
    manager.favorites = favorites
    try { favorites.assignOwner(manager.activeId) } catch {}
    try { historyStore.assignOwner(manager.activeId) } catch {}
    try { power.setIdleMs((Number(manager.readSettings().idleMinutes) || 30) * 60 * 1000) } catch {}
    try { power.setParkFreezeMs((Number(manager.readSettings().parkFreezeSeconds) || 120) * 1000) } catch {}

    login = new LoginManager({
      dir: app.getPath('userData'),
      manager,
      send: (ch, payload) => { try { winMgr.getMainWindow()?.webContents.send(ch, payload) } catch {} },
      log: console.log,
    })
    manager.login = login
    manager.patchSettings({})
    try {
      for (const c of manager.items.values()) downloadService.attachDownloads(session.fromPartition(c.partition))
    } catch {}

    if (!app.isPackaged && !process.env.FXB_USER_DATA) {
      try { await startDevFixtures(8899) } catch {}
    }

    try {
      gateway = await startGateway({ manager, viewHost })
      gatewayCtrl = gateway
      gatewayInfo = { port: gateway.port, token: gateway.token }
    } catch (e) { console.error('[gateway] failed', e) }

    if (mainWindow?.webContents) {
      mainWindow.webContents.once('did-finish-load', () => {
        mainWindow.webContents.send('fxk:gateway', gatewayInfo)
        externalUrls.markReadyAndFlush(process.argv.slice(1))
      })
    }

    try { globalShortcut.register('CommandOrControl+Shift+L', () => manager?.resetLayout?.()) } catch {}
    app.on('will-quit', () => { try { globalShortcut.unregisterAll() } catch {} })
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) winMgr.createWindow() })
  })

  app.on('before-quit', () => {
    try { power?.stop() } catch {}
    try { winMgr.getWindowStateTracker()?.saveNow() } catch {}
    try { manager?.save() } catch {}
  })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
}
