/**
 * 容器、页签、分组、排序与导航 IPC（从 index.js 拆出）。
 */
import { BrowserWindow, screen } from 'electron'
import { isShellSender, rejectNonShellIpc } from './sender-guard.js'
import { buildSearchUrl } from '../search.js'
import { isInternalErrorUrl, extractErrorTargetUrl } from '../../shared/url-input.js'
import { setTabParked } from '../media-control.js'
import { createDragPreview } from '../drag-preview.js'

export function registerContainerIpc ({
  ipcMain,
  getManager,
  getPower,
  getMainWindow,
  getWindowStateTracker,
  detachedWindows,
  stateForWindow,
  nextContainerId,
  captureContainerShot,
  createDetachedWindow,
  wcOf,
  activeTabOf,
  pendingSearch,
  broadcast,
  viewHost,
  senderWin,
  credPreloadPath,
}) {
  ipcMain.handle('fxk:window:toggleMaximize', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender) || getMainWindow()
    if (!win) return false
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
    if (win === getMainWindow()) getWindowStateTracker()?.saveNow?.()
    return win.isMaximized()
  })

  ipcMain.handle('fxk:state', (e) => stateForWindow(BrowserWindow.fromWebContents(e.sender)))
  ipcMain.handle('fxk:container:create', (_e, p) => getManager().createContainer(p))
  ipcMain.handle('fxk:container:rename', (_e, { id, name }) => getManager().renameContainer(id, name))
  ipcMain.handle('fxk:container:setColor', (_e, { id, color }) => getManager().setContainerColor(id, color))
  // 容器级独立代理（F3）：传空串 = 恢复跟随系统代理
  ipcMain.handle('fxk:container:setProxy', (_e, { id, proxy } = {}) => getManager().setContainerProxy(id, proxy))
  // 容器级地区环境预设（语言 / 时区 / 定位）：传空串 = 恢复跟随系统
  ipcMain.handle('fxk:container:setRegion', (_e, { id, region } = {}) => getManager().setContainerRegion(id, region))
  ipcMain.handle('fxk:container:setCert', (_e, { id, certificate }) => getManager().setCertificate(id, certificate))
  ipcMain.handle('fxk:container:getCert', (_e, id) => getManager().getCertificate(id))
  ipcMain.handle('fxk:container:remove', (_e, id, opts) => getManager().removeContainer(id, opts || {}))
  ipcMain.handle('fxk:container:trash', () => getManager().listTrash())
  ipcMain.handle('fxk:container:restoreTrash', (_e, file) => getManager().restoreTrash(file))
  ipcMain.handle('fxk:container:purgeTrash', (e, file) => {
    if (!isShellSender(e && e.sender)) { rejectNonShellIpc('fxk:container:purgeTrash', e); return { ok: false, error: 'forbidden' } }
    return getManager().purgeTrash(file)
  })
  ipcMain.handle('fxk:container:sleep', (_e, id) => getManager().setSleeping(id, true))
  ipcMain.handle('fxk:container:wake', (_e, id) => {
    const manager = getManager()
    const power = getPower()
    const r = manager.setSleeping(id, false)
    const c = manager.get(id)
    if (c?.activeTabId) {
      power?.thaw(c.activeTabId, { force: true })
      setTimeout(() => power?.refresh(c.activeTabId), 120)
    }
    return r
  })
  ipcMain.handle('fxk:container:activate', (_e, arg) => {
    const manager = getManager()
    const power = getPower()
    const id = typeof arg === 'string' ? arg : arg?.id
    const keepActive = typeof arg === 'string' ? false : !!arg?.keepActive
    const r = manager.activateContainer(id, { keepActive })
    const c = manager.get(id)
    if (c?.activeTabId) {
      power?.thaw(c.activeTabId, { force: true })
      setTimeout(() => power?.refresh(c.activeTabId), 120)
    }
    return r
  })
  ipcMain.handle('fxk:container:shot', async (_e, { id } = {}) => {
    if (!getManager().get(id)) return { ok: false }
    const shot = await captureContainerShot(id)
    return shot ? { ok: true, dataUrl: shot } : { ok: false }
  })

  const dragPreview = createDragPreview({ captureContainerShot })
  ipcMain.on('fxk:container:dragPreviewStart', (_e, p) => {
    try { dragPreview.start(p || {}) } catch {}
  })
  ipcMain.on('fxk:container:dragPreviewMove', (_e, p) => {
    try { dragPreview.move(p || {}) } catch {}
  })
  ipcMain.on('fxk:container:dragPreviewStop', () => {
    try { dragPreview.stop() } catch {}
  })

  ipcMain.handle('fxk:container:detach', async (_e, { id, point } = {}) => {
    try { dragPreview.stop() } catch {}
    const manager = getManager()
    if (!manager.get(id)) return { ok: false }
    // 拖拽拆窗（传了 point）时用系统真实光标坐标，确保拖到副屏松手时准确落在副屏
    let dropPoint = point
    if (point) {
      try {
        const cur = screen.getCursorScreenPoint()
        if (Number.isFinite(cur?.x) && Number.isFinite(cur?.y)) {
          dropPoint = { x: Math.round(cur.x - 104), y: Math.round(cur.y - 26) }
        }
      } catch {}
    }
    const shot = await captureContainerShot(id)
    const win = createDetachedWindow(id, dropPoint, shot)
    if (!win) return { ok: false }
    if (manager.activeId === id) {
      const next = nextContainerId(id)
      if (next) manager.activateContainer(next)
      else { manager.activeId = null; manager.touch() }
    }
    broadcast()
    return { ok: true }
  })
  ipcMain.handle('fxk:container:merge', (_e, { id } = {}) => {
    const win = detachedWindows.get(id)
    if (win && !win.isDestroyed()) { win.close(); return { ok: true } }
    return { ok: false }
  })
  ipcMain.handle('fxk:container:focus', (_e, { id } = {}) => {
    const win = detachedWindows.get(id)
    if (!win || win.isDestroyed()) return { ok: false }
    try {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    } catch {}
    return { ok: true }
  })

  // 跨容器网址路由统一跳转辅助（F1）：唤醒目标容器、切过去并激活新页签
  function routeOpenInTarget (targetCid, url, opts = {}) {
    const manager = getManager()
    const power = getPower()
    const target = manager.get(targetCid)
    if (!target) return null
    if (target.sleeping) {
      try { manager.setSleeping(targetCid, false) } catch {}
    }
    const tab = manager.createTab(targetCid, url, { ...opts, background: false })
    manager.activateContainer(targetCid)
    if (tab?.id) {
      power?.thaw(tab.id, { force: true })
      setTimeout(() => power?.refresh(tab.id), 120)
    }
    const dwin = detachedWindows?.get?.(targetCid)
    if (dwin && !dwin.isDestroyed()) {
      try {
        if (dwin.isMinimized()) dwin.restore()
        dwin.show()
        dwin.focus()
      } catch {}
    }
    console.log('[route] 自动切换容器 -> ' + target.name + ' (' + targetCid + ') ' + String(url).slice(0, 100))
    return tab
  }

  // 页签与分组
  ipcMain.handle('fxk:tab:create', (_e, { containerId, url, opts }) => {
    const manager = getManager()
    const u = String(url || '').trim()
    if (u && /^https?:\/\//i.test(u) && !opts?.skipRoute && typeof manager.matchContainerRoute === 'function') {
      const targetCid = manager.matchContainerRoute(u)
      if (targetCid && targetCid !== containerId) {
        return routeOpenInTarget(targetCid, u, opts || {})
      }
    }
    return manager.createTab(containerId, url, opts || {})
  })
  ipcMain.handle('fxk:tab:duplicate', (_e, { containerId, tabId }) => getManager().duplicateTab(containerId, tabId))
  ipcMain.handle('fxk:tab:close', (_e, { containerId, tabId }) => getManager().closeTab(containerId, tabId))
  ipcMain.handle('fxk:tab:activate', (_e, { containerId, tabId, keepActive }) => {
    const power = getPower()
    const r = getManager().activateTab(containerId, tabId, { keepActive: !!keepActive })
    power?.thaw(tabId, { force: true })
    setTimeout(() => power?.refresh(tabId), 120)
    return r
  })
  ipcMain.handle('fxk:tab:pin', (_e, { containerId, tabId }) => getManager().togglePin(containerId, tabId))
  ipcMain.handle('fxk:group:create', (_e, { containerId, name, tabId }) => getManager().createGroup(containerId, name, tabId))
  ipcMain.handle('fxk:group:rename', (_e, { containerId, groupId, name }) => getManager().renameGroup(containerId, groupId, name))
  ipcMain.handle('fxk:group:toggle', (_e, { containerId, groupId }) => getManager().toggleGroup(containerId, groupId))
  ipcMain.handle('fxk:group:delete', (_e, { containerId, groupId, closeTabs }) => getManager().deleteGroup(containerId, groupId, !!closeTabs))
  ipcMain.handle('fxk:group:color', (_e, { containerId, groupId, color }) => getManager().setGroupColor(containerId, groupId, color))
  ipcMain.handle('fxk:group:shortcuts', (_e, { containerId, groupId, list }) => getManager().setGroupShortcuts(containerId, groupId, list))
  ipcMain.handle('fxk:containers:reorder', (_e, ids) => getManager().reorderContainers(ids))
  ipcMain.handle('fxk:tabs:reorder', (_e, { containerId, order }) => getManager().reorderTabs(containerId, order))
  // 页签一键去重（F6）：同一容器内重复网址只留一个
  ipcMain.handle('fxk:tabs:dedupe', (_e, containerId) => getManager().dedupeTabs(containerId))
  ipcMain.handle('fxk:groups:reorder', (_e, { containerId, ids }) => getManager().reorderGroups(containerId, ids))
  ipcMain.handle('fxk:tab:moveGroup', (_e, { containerId, tabId, groupId }) => getManager().moveTabToGroup(containerId, tabId, groupId))
  ipcMain.handle('fxk:tab:meta', (_e, { tabId, patch }) => getManager().setTabMeta(tabId, patch))

  // 导航与搜索（统一地址栏 / 收藏栏 / 联想浮层跳转入口：确保已回收/冻结页签也能 100% 跳转并走 F1 容器路由）
  ipcMain.handle('fxk:tab:goto', (e, { containerId, tabId, url }) => {
    const manager = getManager()
    const power = getPower()
    const u = String(url || '').trim()
    if (!u) return { ok: false, reason: 'empty' }
    // 网址智能路由（F1）：在地址栏输入或跳转命中规则且目标非当前容器时，直接切到目标容器打开
    if (/^https?:\/\//i.test(u) && typeof manager.matchContainerRoute === 'function') {
      const targetCid = manager.matchContainerRoute(u)
      if (targetCid && targetCid !== containerId) {
        routeOpenInTarget(targetCid, u)
        broadcast?.()
        return { ok: true, routed: true, containerId: targetCid }
      }
    }
    const c = manager.get(containerId)
    const t = tabId ? c?.tabs.get(tabId) : activeTabOf(containerId)
    if (!c || !t) return { ok: false, reason: 'no-tab' }

    // 立即同步模型里的目标 URL（即使加载尚未 commit 或失败，地址栏与持久化状态也不会弹回旧网址/空白）
    if (t.url !== u) {
      t.url = u
      t.dirty = false
      manager.save()
      manager.touch()
    }

    // 若页签处于停放或冻结态，先解除节流/解冻再导航，避免在冻结态调用 loadURL 卡住或白屏
    try { power?.unpark?.(t.id, { force: false }) } catch {}
    try { if (power?.isFrozen?.(t.id)) void power.thaw(t.id, { force: false }) } catch {}

    const entry = viewHost?.get?.(t.id)
    const wc = (entry && entry.wc && !entry.wc.isDestroyed()) ? entry.wc : wcOf(t.id)
    if (!wc) {
      // 页签已被内存回收或尚未建视图：现场创建并直接加载目标 URL，绝不静默返回 false！
      if (viewHost?.createView) {
        const created = viewHost.createView({
          tabId: t.id,
          containerId: c.id,
          partition: c.partition,
          url: u,
          preloadPath: credPreloadPath,
          zoom: manager.tabZoom?.(t.id) || null,
          borderRadius: 9,
          hostWin: senderWin ? senderWin(e) : undefined,
        })
        return { ok: !!created, created: !!created }
      }
      return { ok: false, reason: 'no-view' }
    }

    const curRaw = (() => { try { return wc.getURL() || '' } catch { return '' } })()
    if (!isInternalErrorUrl(curRaw) && curRaw === u) {
      // 对当前完全相同的 URL（尤其是 SPA hash 路由）回车：主动刷新，避免 Chromium loadURL 静默无动作
      try { wc.reload() } catch {}
    } else if (viewHost?.has?.(t.id)) {
      viewHost.loadURL(t.id, u)
    } else {
      wc.loadURL(u).catch((err) => {
        if (err && (err.errno === -3 || err.code === 'ERR_ABORTED')) return
        console.error('[nav] goto loadURL failed', t.id, u.slice(0, 120), err?.message || err)
      })
    }
    return { ok: true, created: false }
  })
  ipcMain.handle('fxk:tab:back', (_e, { containerId, tabId }) => {
    const t = tabId ? getManager().get(containerId)?.tabs.get(tabId) : activeTabOf(containerId)
    const wc = t && wcOf(t.id)
    if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
  })
  ipcMain.handle('fxk:tab:forward', (_e, { containerId, tabId }) => {
    const t = tabId ? getManager().get(containerId)?.tabs.get(tabId) : activeTabOf(containerId)
    const wc = t && wcOf(t.id)
    if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
  })
  ipcMain.handle('fxk:tab:reload', (e, { containerId, tabId }, opts = {}) => {
    const manager = getManager()
    const power = getPower()
    const c = manager.get(containerId)
    const t = tabId ? c?.tabs.get(tabId) : activeTabOf(containerId)
    if (!c || !t) return
    const wc = wcOf(t.id)
    if (!wc) {
      if (viewHost?.createView && t.url) {
        viewHost.createView({
          tabId: t.id,
          containerId: c.id,
          partition: c.partition,
          url: t.url,
          preloadPath: credPreloadPath,
          zoom: manager.tabZoom?.(t.id) || null,
          borderRadius: 9,
          hostWin: senderWin ? senderWin(e) : undefined,
        })
      }
      return
    }
    const rawCur = (() => { try { return wc.getURL() || '' } catch { return '' } })()
    const errOrigin = isInternalErrorUrl(rawCur) ? (extractErrorTargetUrl(rawCur) || t.url) : ''
    const mapped = manager.reviveUrlFor(errOrigin || t.url || rawCur)
    try { if (power?.isFrozen?.(t.id)) power.thaw(t.id) } catch {}
    const hard = !!(opts && opts.ignoreCache)
    if (mapped) wc.loadURL(mapped).catch(() => {})
    else if (errOrigin) wc.loadURL(errOrigin).catch(() => {})
    else if (hard) wc.reloadIgnoringCache()
    else wc.reload()
    for (const ms of [450, 1200]) {
      setTimeout(() => { try { if (!wc.isDestroyed()) wc.invalidate() } catch {} }, ms)
    }
  })
  ipcMain.handle('fxk:tab:park', (_e, { tabId, on }) => setTabParked(getManager(), tabId, !!on))
  ipcMain.handle('fxk:tab:devtools', (_e, { containerId, tabId }) => {
    const t = tabId ? getManager().get(containerId)?.tabs.get(tabId) : activeTabOf(containerId)
    const wc = t && wcOf(t.id)
    wc?.openDevTools({ mode: 'detach' })
  })
  ipcMain.handle('fxk:tabs:reloadAll', (_e, containerId) => {
    const manager = getManager()
    const c = manager.get(containerId)
    if (!c) return 0
    let n = 0
    for (const t of c.tabs.values()) {
      const wc = wcOf(t.id)
      if (!wc) continue
      const rawCur = (() => { try { return wc.getURL() || '' } catch { return '' } })()
      const errOrigin = isInternalErrorUrl(rawCur) ? (extractErrorTargetUrl(rawCur) || t.url) : ''
      const mapped = manager.reviveUrlFor(errOrigin || t.url || rawCur)
      if (mapped) wc.loadURL(mapped).catch(() => {})
      else if (errOrigin) wc.loadURL(errOrigin).catch(() => {})
      else wc.reload()
      n++
    }
    return n
  })
  ipcMain.handle('fxk:search:url', async (_e, { query, tabId, engineId }) => {
    const cfg = getManager().readSettings()
    const engine = engineId || cfg.searchEngine || 'bing'
    const r = await buildSearchUrl(query, engine, cfg.customSearchEngines || [])
    if (r && tabId) pendingSearch.set(tabId, { query: String(query || ''), at: Date.now() })
    return r || { url: null, engine, fallback: false }
  })
}
