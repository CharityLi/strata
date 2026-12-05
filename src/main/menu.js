/**
 * 应用顶栏菜单与旧钥匙串凭据迁移（从 index.js 拆出）。
 */
import { app, BrowserWindow, Menu, dialog } from 'electron'
import { loadWindowState } from './window-state.js'

export function createMenuBuilder ({
  appName,
  getMainWindow,
  getManager,
  getLogin,
  getWindowStateTracker,
  sidebar,
  applyZoom,
  sendAppKey,
}) {
  async function migrateOldSecrets () {
    const mainWindow = getMainWindow()
    const manager = getManager()
    const login = getLogin()
    try {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        buttons: ['取消', '开始迁移'],
        defaultId: 1,
        cancelId: 0,
        message: '把旧凭据从系统钥匙串迁移到本地加密？',
        detail:
          '旧版本用 macOS 钥匙串加密密码和开发者证书，重装后容易反复弹授权。\n' +
          '迁移完成后改用本机密钥加密，以后升级不再弹窗。',
      })
      if (response !== 1) return
      let certs = 0
      let creds = 0
      try { certs = manager?.migrateSecrets?.() || 0 } catch (e) { console.error('[cert] migrate', e?.message) }
      try { creds = login?.store?.migrateSecrets?.() || 0 } catch (e) { console.error('[cred] migrate', e?.message) }
      await dialog.showMessageBox(mainWindow, {
        type: 'info',
        message: '迁移完成：开发者证书 ' + certs + ' 个、登录密码 ' + creds + ' 条',
        detail: (certs || creds)
          ? '已改用本地加密，此后不再访问系统钥匙串。'
          : '没有可迁移的旧凭据。',
      })
    } catch (e) { console.error('[migrate]', e?.message) }
  }

  function buildMenu () {
    const isMac = process.platform === 'darwin'
    const mod = isMac ? '\u2318' : 'Ctrl'
    const shiftMod = isMac ? '\u21e7\u2318' : 'Ctrl+Shift'
    return Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu' }] : []),
      { role: 'editMenu' },
      {
        label: '视图',
        submenu: [
          { role: 'reload' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { label: '放大网页', accelerator: 'CommandOrControl+Plus', click: () => applyZoom('in') },
          { label: '缩小网页', accelerator: 'CommandOrControl+-', click: () => applyZoom('out') },
          { label: '实际大小（100%）', accelerator: 'CommandOrControl+0', click: () => applyZoom('reset') },
          { type: 'separator' },
          { label: `标签页搜索…  ${shiftMod}A`, click: () => sendAppKey('palette') },
          { label: `新建标签页  ${mod}T`, click: () => sendAppKey('new-tab') },
          { label: `重新打开关闭的标签页  ${shiftMod}T`, click: () => sendAppKey('reopen-tab') },
          { label: `分屏 / 取消分屏  ${shiftMod}E`, click: () => sendAppKey('toggle-split') },
          { label: `显示 / 隐藏左侧栏  ${mod}B`, click: () => sendAppKey('toggle-sidebar') },
          { label: `收起左侧列表为图标  ${shiftMod}B`, click: () => sendAppKey('toggle-rail') },
          {
            label: `显示 / 隐藏右侧栏  ${isMac ? '\u2325\u2318B' : 'Alt+Ctrl+B'}`,
            accelerator: 'Alt+CommandOrControl+B',
            click: () => {
              const w = BrowserWindow.getFocusedWindow() || getMainWindow()
              if (w && !w.isDestroyed()) { try { sidebar.toggle(w) } catch {} }
            },
          },
          { type: 'separator' },
          { label: `收藏当前页面  ${mod}D`, click: () => sendAppKey('bookmark-current') },
          { label: '收藏夹', click: () => sendAppKey('favorites-panel') },
          { label: `历史记录  ${mod}Y`, click: () => sendAppKey('history-panel') },
          { label: `下载  ${mod}J`, click: () => sendAppKey('downloads-panel') },
          { label: '休眠所有后台标签页', click: () => sendAppKey('sleep-all') },
          { type: 'separator' },
          { label: '迁移钥匙串旧凭据…', click: () => migrateOldSecrets() },
          { type: 'separator' },
          {
            label: '窗口在所有桌面显示',
            type: 'checkbox',
            checked: !!loadWindowState().visibleOnAllWorkspaces,
            click: (item) => {
              try { getMainWindow()?.setVisibleOnAllWorkspaces(!!item.checked) } catch {}
              try { getWindowStateTracker()?.saveNow?.() } catch {}
            },
          },
        ],
      },
      {
        label: '帮助',
        submenu: [
          { label: `关于 ${appName}`, click: () => { try { app.showAboutPanel() } catch {} } },
          { type: 'separator' },
          { label: '打开设置', click: () => { try { getMainWindow()?.webContents.send('fxk:open-settings') } catch {} } },
        ],
      },
    ])
  }

  try {
    app.setAboutPanelOptions({
      applicationName: appName,
      applicationVersion: `v${app.getVersion()}`,
      version: `Electron ${process.versions.electron} · Chromium ${process.versions.chrome}`,
      copyright: '多账号隔离容器浏览器 + Agent 网关',
    })
  } catch {}

  return { buildMenu, migrateOldSecrets }
}
