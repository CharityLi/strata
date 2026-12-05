import { nativeImage } from 'electron'

/**
 * 整窗截图。两种情况要分开处理：
 *
 * ① 目标页签就是「现在正显示的那个」→ 直接 win.webContents.capturePage()。
 * ② 目标页签被停放在后台（CSS .parked → opacity:0 + z-index:0）→ 窗口截图里那块
 *    要么是别的页签、要么是合成器留下的最后一帧（旧帧）。Chromium 根本不为
 *    opacity:0 的 guest 生成新帧，所以「窗口截图 + rect 裁剪」拿出来的永远是旧画面。
 *    这时改用 CDP Page.captureScreenshot 单独取该页签的最新帧（对停放态有效），
 *    再在渲染层用 canvas 把这一帧贴回窗口截图的视口矩形里，得到「壳 + 最新网页」。
 *
 * 2026-11-01 新增（用户反馈：webview 停在后台时窗口截图 + rect 裁剪拿到旧帧）。
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 让壳层与当前可见 webview 强出一帧（等价于 app.js 里的 nudge），否则窗口帧也可能是旧的 */
async function pokeRenderer(win, tabId) {
  const code = `(async () => {
    const f = window.__fxkNudge
    if (typeof f !== 'function') return false
    try { f(${JSON.stringify(tabId || null)}) } catch (e) { return false }
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    return true
  })()`
  try { return await win.webContents.executeJavaScript(code, true) } catch { return false }
}

/** 在渲染层用 canvas 合成：整窗图 + 页面帧（贴到 #viewport 矩形） */
function composeCode(winB64, pageB64, crop) {
  return `(async () => {
    const load = (b) => new Promise((res, rej) => {
      const i = new Image()
      i.onload = () => res(i)
      i.onerror = () => rej(new Error('decode failed'))
      i.src = 'data:image/png;base64,' + b
    })
    const imgs = await Promise.all([${crop ? 'Promise.resolve(null)' : `load(${JSON.stringify(winB64)})`}, load(${JSON.stringify(pageB64)})])
    const a = imgs[0], b = imgs[1]
    const vp = document.getElementById('viewport')
    const r = vp ? vp.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
    const dpr = b.width / Math.max(1, Math.round(r.width)) || (window.devicePixelRatio || 1)
    const cv = document.createElement('canvas')
    if (${crop}) { cv.width = b.width; cv.height = b.height }
    else { cv.width = a.width; cv.height = a.height }
    const ctx = cv.getContext('2d')
    if (${crop}) {
      ctx.drawImage(b, 0, 0)
    } else {
      ctx.drawImage(a, 0, 0)
      const x = Math.round(r.left * (a.width / window.innerWidth))
      const y = Math.round(r.top * (a.height / window.innerHeight))
      const w = Math.round(r.width * (a.width / window.innerWidth))
      const h = Math.round(r.height * (a.height / window.innerHeight))
      ctx.drawImage(b, x, y, w, h)
    }
    return { data: cv.toDataURL('image/png').split(',')[1], rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }, dpr }
  })()`
}

/**
 * @param {object} manager 容器管理器
 * @param {object} driver  Driver
 * @param {object} opts     { containerId, tabId, compose, crop, savePath }
 */
export async function windowShot(manager, driver, opts = {}) {
  const win = manager.win
  if (!win || win.isDestroyed()) throw new Error('窗口已关闭')
  try { win.webContents.setBackgroundThrottling(false) } catch {}

  const cid = opts.containerId || manager.activeId
  const c = manager.get(cid)
  if (!c) throw new Error('容器不存在: ' + cid)
  const tid = opts.tabId || c.activeTabId
  const showingNow = manager.activeId === cid && c.activeTabId === tid

  await pokeRenderer(win, showingNow ? tid : null)
  await sleep(showingNow ? 120 : 60)

  let winImg = null
  for (let i = 0; i < 3; i++) {
    try { winImg = await win.webContents.capturePage() } catch { winImg = null }
    if (winImg && !winImg.isEmpty()) break
    await sleep(150)
  }
  const winB64 = winImg && !winImg.isEmpty() ? winImg.toPNG().toString('base64') : null

  if (!opts.compose) {
    if (!winB64) throw new Error('窗口截图失败（窗口可能已最小化或隐藏）')
    return { base64: winB64, mode: 'window', composed: false, container: cid, tab: tid, showing: showingNow }
  }

  // 目标页签的最新帧：走 CDP，停放（opacity:0）也有效
  const { t, wc } = await driver.resolveReady(cid, tid)
  let pageB64 = null
  let pageErr = null
  try {
    const r = await driver.cdp(wc, 'Page.captureScreenshot', { format: 'png', fromSurface: true })
    pageB64 = (r && r.data) || null
  } catch (e) { pageErr = String((e && e.message) || e) }

  if (showingNow && winB64) {
    return { base64: winB64, mode: 'window(native)', composed: false, container: cid, tab: t.id, showing: true }
  }
  if (!pageB64) {
    if (winB64) return { base64: winB64, mode: 'window(fallback)', composed: false, container: cid, tab: t.id, error: pageErr }
    throw new Error('页面帧获取失败: ' + pageErr)
  }
  if (!winB64) {
    const img = nativeImage.createFromBuffer(Buffer.from(pageB64, 'base64'))
    const sz = img.getSize()
    return { base64: pageB64, mode: 'page', composed: false, container: cid, tab: t.id, width: sz.width, height: sz.height }
  }

  const out = await win.webContents.executeJavaScript(composeCode(winB64, pageB64, !!opts.crop), true)
  return {
    base64: out.data,
    mode: opts.crop ? 'compose(crop)' : 'compose',
    composed: true,
    container: cid,
    tab: t.id,
    showing: false,
    rect: out.rect,
    dpr: out.dpr,
  }
}
