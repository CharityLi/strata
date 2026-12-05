/**
 * 页面几何信息，给截图模块算区域用。
 * 坐标一律返回页面坐标（= 视口坐标 + scrollX/scrollY），和 CDP Page.captureScreenshot 的 clip 一致。
 */
(function (o) {
  o = o || {}
  var de = document.documentElement
  var body = document.body
  var out = {
    ok: true,
    url: location.href,
    vw: window.innerWidth,
    vh: window.innerHeight,
    scrollX: window.scrollX || window.pageXOffset || 0,
    scrollY: window.scrollY || window.pageYOffset || 0,
    docW: Math.max(de ? de.scrollWidth : 0, body ? body.scrollWidth : 0, window.innerWidth),
    docH: Math.max(de ? de.scrollHeight : 0, body ? body.scrollHeight : 0, window.innerHeight),
    dpr: window.devicePixelRatio || 1
  }
  if (o.selector) {
    var el = null
    try { el = document.querySelector(o.selector) } catch (e) { return { ok: false, reason: 'invalid selector: ' + o.selector } }
    if (!el) return { ok: false, reason: 'selector not found: ' + o.selector }
    var r = el.getBoundingClientRect()
    out.rect = { x: r.left + out.scrollX, y: r.top + out.scrollY, w: r.width, h: r.height }
    out.text = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 80)
  }
  return out
})
