// 调试端点：看「视图挂在哪个窗口、矩形是多少」，以及直接对某个窗口的壳执行 JS。
// 用途：WebContentsView 是原生层，不在壳 webContents 的合成里（/debug/html-shot 截不到），
// 系统 screenshot 又可能因为 Space/权限拿不到窗口 —— 排查布局只能靠这些结构化数据。
import { BrowserWindow } from 'electron'
import { readBody, send } from './http.js'

export async function handleDebugViews(req, res, { p, method, viewHost }) {
  if (p === '/debug/views' && method === 'GET') {
    let views = []
    try { views = viewHost?.debugInfo?.() || [] } catch (e) { views = [{ error: String(e && e.message) }] }
    // 顺带把「谁是谁的宿主窗口」报出来，省得再单独查窗口
    let windows = []
    try {
      windows = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).map((w) => ({
        id: w.id, title: w.getTitle(), bounds: w.getBounds(), content: w.getContentBounds(), visible: w.isVisible(),
      }))
    } catch {}
    let overlay = []
    try { overlay = viewHost?.overlayState?.() || [] } catch {}
    return send(res, 200, { ok: true, views, windows, overlay }), true
  }
  if (p === '/debug/win-eval' && method === 'POST') {
    const b = await readBody(req)
    let w = null
    try {
      w = Number.isFinite(Number(b.winId))
        ? BrowserWindow.fromId(Number(b.winId))
        : BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.id !== BrowserWindow.getAllWindows()[0]?.id) || null
    } catch {}
    if (!w || w.isDestroyed()) return send(res, 200, { ok: false, reason: 'window not found' }), true
    try {
      const out = await w.webContents.executeJavaScript(b.code || 'document.title', true)
      return send(res, 200, { ok: true, out, winId: w.id }), true
    } catch (e) {
      return send(res, 200, { ok: false, reason: String(e && e.message), winId: w.id }), true
    }
  }
  // 直接调 view-host 的浮层让位，用来区分「IPC 没到」和「到了没生效」
  if (p === '/debug/views-hide' && method === 'POST') {
    const b = await readBody(req)
    let out = null
    try { out = viewHost?.setVisibleAll?.(!b.on, null) ?? null } catch (e) { out = { ok: false, reason: String(e && e.message) } }
    let views = []
    try { views = viewHost?.debugInfo?.() || [] } catch {}
    return send(res, 200, { ok: true, applied: out, views }), true
  }
  if (p === '/debug/view-reattach' && method === 'POST') {
    const b = await readBody(req)
    let out = null
    try { out = viewHost?.reattachView?.(b.tabId) ?? null } catch (e) { out = { ok: false, reason: String(e && e.message) } }
    return send(res, 200, { ok: !!(out && out.ok), out }), true
  }
  return false
}