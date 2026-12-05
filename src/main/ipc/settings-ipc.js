/**
 * 设置、缩放、内存监控、Safari/外部链接打开等系统扩展 IPC（从 index.js 拆出）。
 */
import { app, BrowserWindow, shell, webContents } from 'electron'
import { execFile } from 'node:child_process'
import { getAppMemoryStats } from '../mem-footprint.js'
import { isInternalNewtabUrl } from '../../shared/url-input.js'
import { getAllSearchEngines, resolveSearchEngine } from '../../shared/search-engines.js'

export function registerSettingsIpc ({
  ipcMain,
  getManager,
  getPower,
  getFavorites,
  getWorkspaces,
  getMainWindow,
  sidebar,
  scopeCid,
  pushDownloads,
  setEditorFindMode,
  applyZoom,
  applyZoomTo,
  wheelIpcAt,
  viewHost,
}) {
  ipcMain.handle('fxk:settings:get', () => ({ ...getManager().readSettings(), downloadsDir: app.getPath('downloads') }))

  // 仅限内置起始页（newtab.html）双向同步搜索引擎切换与自定义引擎增删
  ipcMain.handle('fxk:newtab:searchConfig', (e, patch) => {
    const senderUrl = (() => { try { return e?.sender?.getURL?.() || '' } catch { return '' } })()
    if (!isInternalNewtabUrl(senderUrl)) return { ok: false, error: 'forbidden' }
    const manager = getManager()
    const safePatch = {}
    if (patch && 'searchEngine' in patch) safePatch.searchEngine = patch.searchEngine
    if (patch && 'customSearchEngines' in patch) safePatch.customSearchEngines = patch.customSearchEngines
    const next = manager.patchSettings(safePatch)
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) { try { w.webContents.send('fxk:settings', next) } catch {} }
    }
    const customEngines = Array.isArray(next.customSearchEngines) ? next.customSearchEngines : []
    const activeEngine = resolveSearchEngine(next.searchEngine || 'bing', customEngines)
    const payload = { activeId: activeEngine.id, engines: getAllSearchEngines(customEngines) }
    const code = 'window.__fxkSetSearchConfig && window.__fxkSetSearchConfig(' + JSON.stringify(payload) + ')'
    for (const wc of webContents.getAllWebContents()) {
      try {
        if (!wc || wc.isDestroyed()) continue
        if (!/newtab\.html/i.test(wc.getURL() || '')) continue
        Promise.resolve(wc.executeJavaScript(code, true)).catch(() => {})
      } catch {}
    }
    return { ok: true, ...payload }
  })
  ipcMain.handle('fxk:settings:set', (_e, patch) => {
    const manager = getManager()
    const power = getPower()
    const mainWindow = getMainWindow()
    const next = manager.patchSettings(patch)
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) { try { w.webContents.send('fxk:settings', next) } catch {} }
    }
    if (patch && ('themeMode' in patch || 'themeAccent' in patch)) {
      try { sidebar?.syncTheme?.() } catch {}
    }
    // 起始页（newtab.html）与错误页（error.html）实时跟随主壳主题
    if (patch && 'themeMode' in patch) {
      const mode = next.themeMode === 'dark' ? 'dark' : 'light'
      const code = 'window.__fxkSetThemeMode && window.__fxkSetThemeMode(' + JSON.stringify(mode) + ')'
      for (const wc of webContents.getAllWebContents()) {
        try {
          if (!wc || wc.isDestroyed()) continue
          const u = wc.getURL() || ''
          if (!/(?:newtab|error)\.html/i.test(u)) continue
          Promise.resolve(wc.executeJavaScript(code, true)).catch(() => {})
        } catch {}
      }
    }
    // 起始页搜索引擎清单与当前选中引擎实时跟随设置
    if (patch && ('searchEngine' in patch || 'customSearchEngines' in patch)) {
      const customEngines = Array.isArray(next.customSearchEngines) ? next.customSearchEngines : []
      const activeEngine = resolveSearchEngine(next.searchEngine || 'bing', customEngines)
      const payload = { activeId: activeEngine.id, engines: getAllSearchEngines(customEngines) }
      const code = 'window.__fxkSetSearchConfig && window.__fxkSetSearchConfig(' + JSON.stringify(payload) + ')'
      for (const wc of webContents.getAllWebContents()) {
        try {
          if (!wc || wc.isDestroyed()) continue
          if (!/newtab\.html/i.test(wc.getURL() || '')) continue
          Promise.resolve(wc.executeJavaScript(code, true)).catch(() => {})
        } catch {}
      }
    }
    if (patch && 'editorFind' in patch) {
      try { setEditorFindMode(next.editorFind) } catch {}
    }
    if (patch && 'idleMinutes' in patch) {
      const m = Math.max(1, Math.min(600, Number(next.idleMinutes) || 30))
      try { power?.setIdleMs(m * 60 * 1000) } catch {}
    }
    if (patch && 'parkFreezeSeconds' in patch) {
      const s2 = Math.max(3, Math.min(600, Number(next.parkFreezeSeconds) || 120))
      try { power?.setParkFreezeMs(s2 * 1000) } catch {}
    }
    if (patch && 'agentBadgeStyle' in patch) {
      try { mainWindow?.webContents.send('fxk:agent-badge', next.agentBadgeStyle) } catch {}
    }
    if (patch && 'scope' in patch) {
      try {
        const cid = scopeCid('favorites')
        mainWindow?.webContents.send('fxk:favs', { ...(getFavorites()?.list(cid) || { folders: [], items: [] }), containerId: cid })
      } catch {}
      try { pushDownloads() } catch {}
    }
    return next
  })

  ipcMain.handle('fxk:zoom', (_e, { mode, tabId, from } = {}) => {
    const m = mode === 'out' || mode === 'reset' ? mode : 'in'
    let percent = null
    if (from === 'wheel') {
      const k = tabId || 'active'
      const now = Date.now()
      if (now - (wheelIpcAt.get(k) || 0) < 180) return { ok: false, skipped: 'wheel-cool' }
      wheelIpcAt.set(k, now)
    }
    if (tabId) {
      const wid = getManager()?.webContentsIdOf?.(tabId)
      const wc = wid ? webContents.fromId(wid) : null
      percent = applyZoomTo(wc, tabId, m, 'ipc:' + (from || 'ui'))
      if (!wc) percent = null
    } else {
      percent = applyZoom(m)
    }
    return { ok: percent != null, percent }
  })

  ipcMain.handle('fxk:freeze-frame', async () => {
    try {
      const mainWindow = getMainWindow()
      if (!mainWindow || mainWindow.isDestroyed()) return null
      const img = await mainWindow.webContents.capturePage()
      if (!img || img.isEmpty()) return null
      const size = img.getSize()
      return { dataUrl: 'data:image/png;base64,' + img.toPNG().toString('base64'), width: size.width, height: size.height }
    } catch { return null }
  })

  ipcMain.handle('fxk:agent:activity', () => getManager().agentActivityState())
  ipcMain.handle('fxk:autoGroup:reset', () => getManager().resetAutoGroupMarks())

  // 工作区快照 IPC
  ipcMain.handle('fxk:workspace:list', () => getWorkspaces()?.list?.() || [])
  ipcMain.handle('fxk:workspace:save', (_e, { name, id } = {}) => getWorkspaces()?.saveCurrent?.(name, id) || null)
  ipcMain.handle('fxk:workspace:apply', (_e, id) => getWorkspaces()?.apply?.(id) || { ok: false })
  ipcMain.handle('fxk:workspace:remove', (_e, id) => getWorkspaces()?.remove?.(id) || false)
  ipcMain.handle('fxk:workspace:rename', (_e, { id, name } = {}) => getWorkspaces()?.rename?.(id, name) || false)

  ipcMain.handle('fxk:view:invalidate', (_e, wcId) => {
    try {
      const wc = webContents.fromId(Number(wcId))
      if (!wc || wc.isDestroyed()) return false
      wc.invalidate()
      for (const delay of [80, 320]) {
        setTimeout(() => { try { if (!wc.isDestroyed()) wc.invalidate() } catch {} }, delay)
      }
      return true
    } catch { return false }
  })

  ipcMain.handle('fxk:mem:stats', async () => {
    const res = await getAppMemoryStats({ app, viewHost })
    if (!res || !res.ok) return res
    const { pidToMb: _ignore, ...publicStats } = res
    return publicStats
  })

  ipcMain.handle('fxk:openInSafari', async (_e, url) => {
    try {
      const u = String(url || '')
      if (!/^https?:\/\//i.test(u)) return { ok: false, error: '不是网页地址' }
      const run = (args) => new Promise((resolve, reject) => {
        execFile('open', args, (err) => (err ? reject(err) : resolve()))
      })
      await run(['-a', 'Safari']).catch(() => {})
      await new Promise((r) => setTimeout(r, 900))
      await run(['-a', 'Safari', u])
      return { ok: true }
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) }
    }
  })

  ipcMain.handle('fxk:openExternal', async (_e, url) => {
    try {
      const u = String(url || '')
      if (!/^(https?:|x-apple\.|ms-settings:|file:)/i.test(u)) return { ok: false, error: '不支持的地址' }
      await shell.openExternal(u)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) }
    }
  })
}
