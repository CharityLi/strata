/**
 * 默认网页浏览器协议接管（系统投递的 http / https 外部链接，从 index.js 拆出）。
 */
export function createExternalUrlHandler ({ getManager, getMainWindow, testHidden }) {
  const pendingExternalUrls = []
  let externalUrlReady = false

  function pickContainerForUrl (url) {
    let host = ''
    try { host = new URL(url).hostname } catch { return null }
    const manager = getManager()
    const list = [...(manager?.items?.values?.() || [])]
    if (!list.length) return null
    // 用户配的网址路由规则（F1）优先：命中就直接进指定容器，不再猜同域名
    const routed = manager?.matchContainerRoute?.(url)
    if (routed) return routed
    const bare = host.replace(/^www\./, '')
    const tabsOf = (c) => (c.tabs instanceof Map ? [...c.tabs.values()] : (Array.isArray(c.tabs) ? c.tabs : []))
    const sameHost = list.find((c) => tabsOf(c).some((t) => {
      try { return new URL(t.url).hostname.replace(/^www\./, '') === bare } catch { return false }
    }))
    if (sameHost) return sameHost.id
    if (!/(^|\.)fxiaoke\.com$/i.test(host)) {
      const xy = list.find((c) => /小鱼仔/.test(c.name))
      if (xy) return xy.id
    }
    return manager.activeId || list[0].id
  }

  async function flushExternalUrls () {
    if (!externalUrlReady) return
    const manager = getManager()
    const mainWindow = getMainWindow()
    while (pendingExternalUrls.length) {
      const url = pendingExternalUrls.shift()
      try {
        const cid = pickContainerForUrl(url)
        if (!cid) { console.error('[open-url] 没有可用容器', url); continue }
        const target = manager.get?.(cid)
        if (target?.sleeping) { try { manager.setSleeping(cid, false) } catch {} }
        await manager.createTab(cid, url, { background: false })
        try { manager.activateContainer?.(cid) } catch {}
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore()
          if (!testHidden) {
            if (!mainWindow.isVisible()) mainWindow.show()
            mainWindow.focus()
          }
        }
        console.log('[open-url]', url, '->', cid)
      } catch (e) { console.error('[open-url] failed', url, e?.message) }
    }
  }

  function handleExternalUrl (url) {
    const u = String(url || '')
    if (!/^https?:\/\//i.test(u)) return false
    pendingExternalUrls.push(u)
    void flushExternalUrls()
    return true
  }

  function markReadyAndFlush (argv) {
    const argvUrl = (argv || []).find((a) => /^https?:\/\//i.test(String(a)))
    if (argvUrl) pendingExternalUrls.push(argvUrl)
    externalUrlReady = true
    void flushExternalUrls()
  }

  return { handleExternalUrl, markReadyAndFlush }
}
