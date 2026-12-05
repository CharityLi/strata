(function (opts) {
  opts = opts || {}
  var MAX = opts.max || 300
  var SEL = 'a,button,input,select,textarea,summary,[role],[contenteditable=""],[contenteditable="true"],[tabindex],[onclick]'
  var out = []
  var n = 0
  var seen = typeof WeakSet !== 'undefined' ? new WeakSet() : null

  function cleanup(doc) {
    try {
      var nodes = doc.querySelectorAll('[data-fxk-ref]')
      for (var i = 0; i < nodes.length; i++) nodes[i].removeAttribute('data-fxk-ref')
    } catch (e) {}
  }

  function isVisible(el) {
    try {
      var r = el.getBoundingClientRect()
      if (r.width < 3 || r.height < 3) return false
      var cs = window.getComputedStyle(el)
      if (cs.visibility === 'hidden' || cs.display === 'none') return false
      if (parseFloat(cs.opacity) === 0) return false
      return true
    } catch (e) { return false }
  }

  function textOf(el) {
    var t = el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || ''
    if (!t) {
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
        t = el.getAttribute('name') || el.id || ''
      }
    }
    if (!t) t = el.innerText || el.textContent || ''
    t = String(t).replace(/\s+/g, ' ').trim()
    return t.slice(0, 80)
  }

  function walk(doc, ox, oy) {
    if (n >= MAX) return
    var nodes
    try { nodes = doc.querySelectorAll(SEL) } catch (e) { return }
    // 补充 cursor:pointer 的伪按钮（span/div 之类）
    var extraList = []
    try {
      var ex = doc.querySelectorAll('span,div,i,em,li,label')
      var arr = []
      for (var q = 0; q < ex.length; q++) {
        var c2 = ex[q]
        if (c2.children.length > 2) continue
        var tx = (c2.innerText || '').trim()
        if (!tx || tx.length > 30) continue
        var cu = ''
        try { cu = window.getComputedStyle(c2).cursor } catch (e2) { cu = '' }
        if (cu === 'pointer') arr.push(c2)
      }
      extraList = arr
    } catch (e3) {}
    if (extraList.length) {
      var merged = []
      for (var mi = 0; mi < nodes.length; mi++) merged.push(nodes[mi])
      for (var mj = 0; mj < extraList.length; mj++) if (merged.indexOf(extraList[mj]) < 0) merged.push(extraList[mj])
      nodes = merged
    }
    for (var i = 0; i < nodes.length && n < MAX; i++) {
      var el = nodes[i]
      if (seen && seen.has(el)) continue
      if (seen) seen.add(el)
      if (el.tagName === 'INPUT' && el.type === 'hidden') continue
      if (!isVisible(el)) continue
      var r = el.getBoundingClientRect()
      var ref = 'e' + (++n)
      try { el.setAttribute('data-fxk-ref', ref) } catch (e) {}
      var tag = el.tagName.toLowerCase()
      var role = el.getAttribute('role') || tag
      out.push({
        ref: ref,
        tag: tag,
        role: role,
        type: el.getAttribute('type') || '',
        name: textOf(el),
        value: (el.value === undefined || el.value === null) ? '' : String(el.value).slice(0, 120),
        checked: typeof el.checked === 'boolean' ? el.checked : undefined,
        disabled: !!el.disabled,
        x: Math.round(r.left + ox),
        y: Math.round(r.top + oy),
        w: Math.round(r.width),
        h: Math.round(r.height)
      })
    }
    var frames = doc.querySelectorAll('iframe')
    for (var j = 0; j < frames.length && n < MAX; j++) {
      var fd = null
      try { fd = frames[j].contentDocument } catch (e) { fd = null }
      if (!fd) continue
      var fr = frames[j].getBoundingClientRect()
      walk(fd, ox + fr.left, oy + fr.top)
    }
  }

  cleanup(document)
  walk(document, 0, 0)
  return {
    url: location.href,
    title: document.title,
    scrollY: Math.round(window.scrollY || 0),
    elements: out,
    truncated: n >= MAX
  }
})