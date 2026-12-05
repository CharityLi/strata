/**
 * 在页面里按文字找元素（不要求可点击），返回最小面积的命中元素。
 * 截图/标注用：'互联用户许可' 这种纯文本标题也能定位。
 */
(function (target) {
  var t0 = String(target || '').replace(/\s+/g, ' ').trim()
  if (!t0) return { ok: false, reason: 'empty text' }
  function norm(s) { return String(s || '').replace(/\s+/g, ' ').trim() }
  function visible(el) {
    try {
      var r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) return false
      var cs = getComputedStyle(el)
      return cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) !== 0
    } catch (e) { return false }
  }
  function textOf(el) {
    return norm(el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.value || el.getAttribute('placeholder') || '')
  }
  function cssEscape(s) { return String(s).replace(/["\\]/g, '\\$&') }
  function makeSelector(el) {
    if (el.id) return '#' + el.id
    var attrs = ['data-testid', 'data-id', 'data-name', 'data-field', 'name', 'aria-label', 'title']
    for (var i = 0; i < attrs.length; i++) {
      var v = el.getAttribute(attrs[i])
      if (v && v.length < 60) return el.tagName.toLowerCase() + '[' + attrs[i] + '="' + cssEscape(v) + '"]'
    }
    var parts = []
    var cur = el
    var depth = 0
    while (cur && cur.nodeType === 1 && depth < 6) {
      var tag = cur.tagName.toLowerCase()
      var parent = cur.parentElement
      if (!parent) { parts.unshift(tag); break }
      var idx = 0
      var sibs = parent.children
      for (var j = 0; j < sibs.length; j++) { if (sibs[j] === cur) { idx = j + 1 } }
      parts.unshift(tag + ':nth-of-type(' + idx + ')')
      cur = parent
      depth++
    }
    return parts.join(' > ')
  }
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, HEAD: 1, META: 1, LINK: 1, TITLE: 1 }
  var all = document.body ? document.body.querySelectorAll('*') : []
  var exact = null, exactArea = Infinity
  var part = null, partArea = Infinity
  for (var i = 0; i < all.length; i++) {
    var el = all[i]
    if (SKIP[el.tagName]) continue
    if (!visible(el)) continue
    var t = textOf(el)
    if (!t || t.length > 300) continue
    var r = el.getBoundingClientRect()
    var area = r.width * r.height
    if (t === t0) { if (area < exactArea) { exact = el; exactArea = area } }
    else if (part === null && t.indexOf(t0) >= 0 && t.length <= t0.length + 60 && area < partArea) { part = el; partArea = area }
  }
  var found = exact || part
  if (!found) return { ok: false, reason: 'no element with text: ' + t0 }
  var fr = found.getBoundingClientRect()
  return {
    ok: true,
    mode: exact ? 'exact' : 'contains',
    selector: makeSelector(found),
    text: textOf(found).slice(0, 80),
    rect: { x: fr.left + (window.scrollX || 0), y: fr.top + (window.scrollY || 0), w: fr.width, h: fr.height }
  }
})
