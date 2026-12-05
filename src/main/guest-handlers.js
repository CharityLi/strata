/**
 * 网页内容视图（guest webContents）业务能力挂钩（从 index.js 拆出）。
 * 包含：崩溃自动重载、GitHub 汉化、Passkey 监测、纷享自动登录、原生网页右键菜单、
 * target=_blank / window.open 策略、临时下载页签自动关闭、浏览历史记录。
 */
import { BrowserWindow, Menu, clipboard, webContents } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { AGENT_AUTO_GROUP } from './container-manager.js'
import { ENGINES, isBingHost, markBingFailed, markBingOk } from './search.js'
import { isInternalErrorUrl, extractErrorTargetUrl } from '../shared/url-input.js'
import { getAllSearchEngines, resolveSearchEngine } from '../shared/search-engines.js'
import * as glanceHost from './glance-host.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ERROR_PAGE_URL = pathToFileURL(path.join(__dirname, '../renderer/error.html')).toString()

// 预加载内置注入脚本
let GITHUB_I18N_SRC = null
try {
  const tpl = fs.readFileSync(path.join(__dirname, 'inject/github-i18n.js'), 'utf8')
  const dict = JSON.parse(fs.readFileSync(path.join(__dirname, 'inject/github-i18n.dict.json'), 'utf8'))
  const KEY = 'const DICT = /*__FXK_DICT__*/{}'
  GITHUB_I18N_SRC = tpl.includes(KEY) ? tpl.replace(KEY, 'const DICT = ' + JSON.stringify(dict)) : tpl
  console.log('[i18n] GitHub 汉化词表 ' + Object.keys(dict).length + ' 条')
} catch (e) { console.warn('[i18n] 读取 github-i18n 资源失败', e?.message) }

let PASSKEY_WATCH_SRC = null
try {
  PASSKEY_WATCH_SRC = fs.readFileSync(path.join(__dirname, 'inject/passkey-watch.js'), 'utf8')
} catch (e) { console.warn('[passkey] 读取注入脚本失败', e?.message) }

function injectPasskeyWatch (wc) {
  if (!PASSKEY_WATCH_SRC) return
  try {
    const u = wc.getURL() || ''
    if (!/^https?:/i.test(u)) return
    Promise.resolve(wc.executeJavaScript(PASSKEY_WATCH_SRC, true)).catch(() => {})
  } catch {}
}

function injectGithubI18n (wc) {
  if (!GITHUB_I18N_SRC) return
  try {
    const u = wc.getURL() || ''
    if (!/^https?:\/\/([^/]+\.)?github\.com(\/|$|:|\?|#)/i.test(u)) return
    Promise.resolve(wc.executeJavaScript(GITHUB_I18N_SRC, true)).catch(() => {})
  } catch {}
}

export function createGuestHandlers ({
  getManager,
  getPower,
  getLogin,
  getHistory,
  getMainWindow,
  isDownloadUrl,
  pendingSearch,
  applyZoomTo,
  broadcast,
  onPageInteract,
}) {
  const tempDownloadTabs = new Map()
  const TEMP_DL_TAB_WINDOW_MS = 10000

  function rememberTempDownloadTab (containerId, tab, url) {
    if (!tab || !tab.id) return
    const now = Date.now()
    for (const [k, v] of tempDownloadTabs) if (now - v.at > TEMP_DL_TAB_WINDOW_MS) tempDownloadTabs.delete(k)
    if (tempDownloadTabs.size > 32) tempDownloadTabs.delete(tempDownloadTabs.keys().next().value)
    tempDownloadTabs.set(tab.id, { tabId: tab.id, containerId, url: String(url || ''), at: now })
  }

  function closeTempDownloadTab ({ fromWc, url }) {
    const manager = getManager()
    const now = Date.now()
    const dlUrl = String(url || '')
    if (/^blob:/i.test(dlUrl)) return
    for (const rec of [...tempDownloadTabs.values()]) {
      if (now - rec.at > TEMP_DL_TAB_WINDOW_MS) { tempDownloadTabs.delete(rec.tabId); continue }
      let wcId = 0
      try { wcId = manager.webContentsIdOf(rec.tabId) || 0 } catch {}
      if (!wcId) { tempDownloadTabs.delete(rec.tabId); continue }
      const fromMatch = !!(fromWc && !fromWc.isDestroyed() && fromWc.id === wcId)
      if (!fromMatch && !(rec.url && dlUrl && rec.url === dlUrl)) continue
      let cur = ''
      try { const wc = webContents.fromId(wcId); cur = wc && !wc.isDestroyed() ? wc.getURL() : '' } catch {}
      const blankStart = !rec.url || /^about:/i.test(rec.url)
      const onDownloadUrl = !!cur && cur === dlUrl
      if (!(blankStart || onDownloadUrl || rec.url === dlUrl)) continue
      tempDownloadTabs.delete(rec.tabId)
      try {
        if (manager.closeTab(rec.containerId, rec.tabId, { silent: true })) {
          console.log('[download] 收掉临时下载页签', rec.tabId, '<-', dlUrl)
          broadcast()
        }
      } catch (e) { console.error('[download] closeTempDownloadTab', e && e.message) }
    }
  }

  function hookHistory (wc, tabId) {
    if (!wc || wc.__fxkHistory) return
    wc.__fxkHistory = true
    let lastUrl = ''
    const record = () => {
      try {
        if (wc.isDestroyed()) return
        const url = wc.getURL()
        if (!/^https?:/i.test(url)) return
        const manager = getManager()
        const found = manager?.findTab(tabId)
        const title = (() => { try { return wc.getTitle() } catch { return '' } })() || found?.tab?.title || ''
        if (url === lastUrl && title) return
        lastUrl = url
        getHistory()?.add({
          url,
          title,
          containerId: found?.container?.id,
          containerName: found?.container?.name,
          tabId,
        })
      } catch {}
    }
    wc.on('did-navigate', record)
    wc.on('did-navigate-in-page', (_e, _url, isMainFrame) => { if (isMainFrame) record() })
    wc.on('page-title-updated', record)
    wc.on('did-finish-load', record)
  }

  // 内置起始页（newtab.html）与错误页（error.html）主题及搜索引擎同步：
  // 起始页/错误页只跟 Strata 主壳的浅色/深色，不再跟随 macOS 系统外观；起始页同时同步搜索引擎偏好。
  function syncNewtabTheme (wc) {
    try {
      if (!wc || wc.isDestroyed()) return
      const u = wc.getURL() || ''
      const isNewtab = /newtab\.html/i.test(u)
      const isErr = isInternalErrorUrl(u)
      if (!isNewtab && !isErr) return
      const cfg = getManager()?.readSettings?.() || {}
      const mode = cfg.themeMode === 'dark' ? 'dark' : 'light'
      Promise.resolve(wc.executeJavaScript('window.__fxkSetThemeMode && window.__fxkSetThemeMode(' + JSON.stringify(mode) + ')', true)).catch(() => {})
      if (isNewtab) {
        const customEngines = Array.isArray(cfg.customSearchEngines) ? cfg.customSearchEngines : []
        const activeEngine = resolveSearchEngine(cfg.searchEngine || 'bing', customEngines)
        const payload = { activeId: activeEngine.id, engines: getAllSearchEngines(customEngines) }
        Promise.resolve(wc.executeJavaScript('window.__fxkSetSearchConfig && window.__fxkSetSearchConfig(' + JSON.stringify(payload) + ')', true)).catch(() => {})
      }
    } catch {}
  }

  function attachGuestHandlers (wc, tabId) {
    if (!wc || wc.isDestroyed() || wc.__fxkHandler) return false
    wc.__fxkHandler = true

    // 点击主网页任意位置或主网页获得焦点时，自动收起已展开的右侧栏（根治点外无法缩小）
    if (typeof onPageInteract === 'function') {
      wc.on('before-mouse-event', (_ev, mouse) => {
        if (mouse && mouse.type === 'mouseDown') {
          try { onPageInteract(wc, tabId, 'mousedown') } catch {}
        }
      })
      wc.on('focus', () => {
        try { onPageInteract(wc, tabId, 'focus') } catch {}
      })
    }

    wc.on('render-process-gone', (_ev, details) => {
      console.error('[webview] render-process-gone', tabId, JSON.stringify(details))
      try { getPower()?.forget?.(tabId) } catch {}
      if (details?.reason === 'clean-exit') return
      setTimeout(() => {
        try {
          if (wc.isDestroyed()) return
          const manager = getManager()
          const found = manager.findTab(tabId)
          if (!found) return
          const u = (() => { try { return wc.getURL() } catch { return '' } })() || found.tab?.url || ''
          const mapped = manager.reviveUrlFor(u)
          if (mapped) wc.loadURL(mapped)
          else if (u && !/^about:/i.test(u)) wc.loadURL(u)
          else wc.reload()
          console.log('[webview] auto-reload after crash', tabId)
        } catch (e) { console.error('[webview] auto-reload failed', e?.message) }
      }, 600)
    })

    wc.on('dom-ready', () => injectGithubI18n(wc))
    wc.on('did-finish-load', () => injectGithubI18n(wc))
    wc.on('dom-ready', () => injectPasskeyWatch(wc))
    wc.on('did-finish-load', () => injectPasskeyWatch(wc))
    wc.on('dom-ready', () => syncNewtabTheme(wc))
    wc.on('did-finish-load', () => syncNewtabTheme(wc))

    wc.on('did-finish-load', () => {
      try {
        const u = wc.getURL() || ''
        if (isBingHost(u)) markBingOk()
        if (!/^https?:\/\/([^/]+\.)?fxiaoke\.com(\/|$|:)/i.test(u)) return
        setTimeout(() => { void getLogin()?.maybeAutoLogin?.(tabId) }, 1200)
      } catch {}
    })

    wc.on('context-menu', (_ev, p) => {
      try {
        const manager = getManager()
        const zoom = () => { try { return Math.round((wc.getZoomFactor() || 1) * 100) } catch { return 100 } }
        const items = []
        items.push({ label: '后退', enabled: (() => { try { return wc.canGoBack() } catch { return false } })(), click: () => { try { wc.goBack() } catch {} } })
        items.push({ label: '前进', enabled: (() => { try { return wc.canGoForward() } catch { return false } })(), click: () => { try { wc.goForward() } catch {} } })
        items.push({
          label: '重新加载',
          click: () => {
            try {
              const t = manager.findTab?.(tabId)?.tab
              const rawCur = wc.getURL()
              const targetUrl = isInternalErrorUrl(rawCur) ? (extractErrorTargetUrl(rawCur) || t?.url || '') : ''
              const mapped = manager.reviveUrlFor(targetUrl || t?.url || rawCur)
              if (mapped) wc.loadURL(mapped)
              else if (targetUrl) wc.loadURL(targetUrl)
              else wc.reload()
            } catch {}
          },
        })
        items.push({ label: '强制重新加载（不用缓存）', click: () => { try { wc.reloadIgnoringCache() } catch {} } })
        items.push({ type: 'separator' })
        if (p.isEditable) {
          const fl = p.editFlags || {}
          items.push({ label: '撤销', enabled: !!fl.canUndo, click: () => { try { wc.undo() } catch {} } })
          items.push({ label: '重做', enabled: !!fl.canRedo, click: () => { try { wc.redo() } catch {} } })
          items.push({ type: 'separator' })
          items.push({ label: '剪切', enabled: !!fl.canCut, click: () => { try { wc.cut() } catch {} } })
          items.push({ label: '复制', enabled: !!fl.canCopy, click: () => { try { wc.copy() } catch {} } })
          items.push({ label: '粘贴', enabled: !!fl.canPaste, click: () => { try { wc.paste() } catch {} } })
          items.push({ label: '全选', enabled: !!fl.canSelectAll, click: () => { try { wc.selectAll() } catch {} } })
        } else if (p.selectionText && p.selectionText.trim()) {
          items.push({ label: '复制', click: () => { try { wc.copy() } catch {} } })
          items.push({ label: '全选', click: () => { try { wc.selectAll() } catch {} } })
        } else {
          items.push({ label: '全选', click: () => { try { wc.selectAll() } catch {} } })
        }
        const openInThisContainer = (url) => {
          const found = manager.findTab(tabId)
          const cid = found?.container?.id
          if (!cid || !url) return
          manager.createTab(cid, url)
        }
        // 轻预览（F4）：不新开页签、不污染浏览历史，就在当前窗口浮一层大预览
        const openGlanceHere = (url) => {
          try {
            if (!url) return
            const found = manager.findTab(tabId)
            const c = found?.container || null
            let win = null
            try { win = BrowserWindow.fromWebContents(wc) } catch {}
            if (!win || win.isDestroyed()) win = getMainWindow()
            if (!win || win.isDestroyed()) return
            glanceHost.openGlance(win, { url, partition: c?.partition, containerId: c?.id, sourceWcId: wc.id })
          } catch (e) { console.warn('[glance] 右键轻预览失败', e?.message) }
        }
        if (p.linkURL) {
          items.push({ type: 'separator' })
          items.push({ label: '轻预览打开（Glance）', click: () => openGlanceHere(p.linkURL) })
          items.push({ label: '在新标签页中打开链接', click: () => openInThisContainer(p.linkURL) })
          items.push({ label: '复制链接地址', click: () => { try { clipboard.writeText(p.linkURL) } catch {} } })
        }
        if (p.srcURL) {
          if (!p.linkURL) items.push({ type: 'separator' })
          items.push({ label: '在新标签页中打开图片', click: () => openInThisContainer(p.srcURL) })
          items.push({ label: '复制图片地址', click: () => { try { clipboard.writeText(p.srcURL) } catch {} } })
        }
        items.push({ type: 'separator' })
        items.push({ label: '放大（当前 ' + zoom() + '%）', click: () => applyZoomTo(wc, tabId, 'in', 'menu') })
        items.push({ label: '缩小（当前 ' + zoom() + '%）', click: () => applyZoomTo(wc, tabId, 'out', 'menu') })
        items.push({ label: '实际大小（100%）', click: () => applyZoomTo(wc, tabId, 'reset', 'menu') })
        items.push({ type: 'separator' })
        items.push({ label: '查看网页源代码', click: () => { try { openInThisContainer('view-source:' + wc.getURL()) } catch {} } })
        items.push({ label: '检查（开发者工具）', click: () => { try { wc.inspectElement(p.x, p.y) } catch {} } })
        items.push({ label: '打开/关闭开发者工具', click: () => { try { if (wc.isDevToolsOpened()) wc.closeDevTools(); else wc.openDevTools({ mode: 'detach' }) } catch {} } })
        const menu = Menu.buildFromTemplate(items)
        menu.popup({ window: getMainWindow() || undefined })
      } catch (e) { console.error('[context-menu] failed', e?.message) }
    })

    wc.on('unresponsive', () => console.warn('[webview] unresponsive', tabId))
    wc.on('responsive', () => console.log('[webview] responsive', tabId))

    wc.on('did-fail-load', (_ev, code, desc, failedUrl, isMainFrame) => {
      if (!isMainFrame) return
      if (code === -3 || code === 0) return
      const targetUrl = String(failedUrl || '')
      if (isInternalErrorUrl(targetUrl)) return

      // Bing 搜索（含 www.bing.com / cn.bing.com 跳转）加载失败 → 自动降级百度，并缓存降级态
      if (isBingHost(targetUrl)) {
        const p = pendingSearch.get(tabId)
        let q = (p && Date.now() - p.at <= 30000) ? p.query : ''
        if (!q) {
          try { q = new URL(targetUrl).searchParams.get('q') || '' } catch {}
        }
        if (q) {
          pendingSearch.delete(tabId)
          markBingFailed()
          const fallbackUrl = ENGINES.baidu.build(q)
          console.log('[search] bing 加载失败(' + code + ' ' + desc + ')，自动降级百度：' + fallbackUrl)
          try { wc.loadURL(fallbackUrl).catch(() => {}) } catch {}
          return
        }
      }

      // 其余主文档加载失败：Electron WebContentsView 默认只显示一片纯白，必须加载内置错误页
      // 让用户明确区分「加载失败（附错误码与重试/搜索按钮）」与「白屏 BUG」。
      try {
        if (wc.isDestroyed()) return
        const cfg = getManager()?.readSettings?.() || {}
        const theme = cfg.themeMode === 'dark' ? 'dark' : 'light'
        const activeEngine = resolveSearchEngine(cfg.searchEngine || 'bing', cfg.customSearchEngines || [])
        const qs = new URLSearchParams({
          url: targetUrl,
          code: String(code || ''),
          desc: String(desc || ''),
          theme,
          engine: activeEngine.id,
          engineLabel: activeEngine.label,
          searchTemplate: activeEngine.urlTemplate,
        })
        console.log('[nav] 页面加载失败(' + code + ' ' + desc + ') -> 错误页:', targetUrl.slice(0, 120))
        wc.loadURL(ERROR_PAGE_URL + '?' + qs.toString()).catch(() => {})
      } catch (e) {
        console.error('[nav] 加载内置错误页失败', e?.message)
      }
    })

    // 页内普通跳转（如起始页快捷入口、起始页搜索、普通 <a href> 点击）：
    // ① 若跳转到 Bing 搜索页，同步记录 pendingSearch，确保起始页发起的搜索也能享受 Bing→百度自动降级；
    // ② 跨站或从起始页跳转命中网址智能路由（F1）时自动切容器打开。
    wc.on('will-navigate', (ev, url) => {
      if (!url || !/^https?:\/\//i.test(url)) return
      if (isBingHost(url)) {
        try {
          const q = new URL(url).searchParams.get('q')
          if (q) pendingSearch.set(tabId, { query: q, at: Date.now() })
        } catch {}
      }
      const manager = getManager()
      if (typeof manager?.matchContainerRoute !== 'function') return
      const found = manager.findTab(tabId)
      const cid = found?.container?.id
      if (!cid) return
      let targetCid = null
      try { targetCid = manager.matchContainerRoute(url) } catch {}
      if (!targetCid || targetCid === cid) return
      let curHost = ''
      let nextHost = ''
      try { curHost = new URL(wc.getURL() || '').hostname.toLowerCase() } catch {}
      try { nextHost = new URL(url).hostname.toLowerCase() } catch {}
      if (curHost && nextHost && curHost === nextHost) return
      ev.preventDefault()
      try {
        const target = manager.get(targetCid)
        if (target?.sleeping) { try { manager.setSleeping(targetCid, false) } catch {} }
        manager.createTab(targetCid, url, { background: false })
        manager.activateContainer(targetCid)
        console.log('[route] 页内跳转路由 ' + cid + ' -> ' + targetCid + ' ' + String(url).slice(0, 100))
        broadcast()
      } catch (e) { console.warn('[route] 页内跳转路由失败', e?.message) }
    })

    wc.setWindowOpenHandler(({ url }) => {
      const manager = getManager()
      const found = manager.findTab(tabId)
      if (found && url && isDownloadUrl(url)) {
        try { wc.downloadURL(url) } catch (e) { console.error('[download] downloadURL', e?.message) }
        return { action: 'deny' }
      }
      const sameGroup = found?.tab?.groupId || null
      const sameGroupInfo = sameGroup && found ? found.container.groups.get(sameGroup) : null
      const inheritGroup = sameGroupInfo && !sameGroupInfo.ruleId && sameGroupInfo.name !== AGENT_AUTO_GROUP ? sameGroup : null
      // 跨容器自动路由（F1）：网址命中 settings.containerRoutes 且目标容器不是当前容器时，
      // 直接在该容器里开页签并切过去 —— 否则用户会以为「路由没生效」（页签仍开在当前容器里）。
      if (found && url && /^(https?|blob|data):/i.test(url) && typeof manager.matchContainerRoute === 'function') {
        let targetCid = null
        try { targetCid = manager.matchContainerRoute(url) } catch {}
        const cid = found.container?.id
        if (targetCid && cid && targetCid !== cid) {
          try {
            const target = manager.get(targetCid)
            if (target?.sleeping) { try { manager.setSleeping(targetCid, false) } catch {} }
            manager.createTab(targetCid, url, { background: false })
            manager.activateContainer(targetCid)
            console.log('[route] 跨容器路由 ' + cid + ' -> ' + targetCid + ' ' + String(url).slice(0, 100))
            broadcast()
          } catch (e) { console.warn('[route] 跨容器路由失败', e?.message) }
          return { action: 'deny' }
        }
      }
      if (found && url && /^(https?|blob|data):/i.test(url)) {
        const tab = manager.createTab(found.container.id, url, { groupId: inheritGroup })
        rememberTempDownloadTab(found.container.id, tab, url)
        broadcast()
      }
      return { action: 'deny' }
    })

    return true
  }

  return { attachGuestHandlers, hookHistory, closeTempDownloadTab, syncNewtabTheme }
}
