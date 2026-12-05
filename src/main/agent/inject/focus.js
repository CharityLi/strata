(function (ref) {
  function find(doc) {
    var el = null
    try { el = doc.querySelector('[data-fxk-ref="' + ref + '"]') } catch (e) { return null }
    if (el) return el
    var frames = doc.querySelectorAll('iframe')
    for (var i = 0; i < frames.length; i++) {
      var fd = null
      try { fd = frames[i].contentDocument } catch (e) { fd = null }
      if (!fd) continue
      var hit = find(fd)
      if (hit) return hit
    }
    return null
  }
  var el = find(document)
  if (!el) return { ok: false, reason: 'ref not found: ' + ref }
  try {
    el.focus()
    if (typeof el.select === 'function') el.select()
    else if (el.isContentEditable) {
      var range = document.createRange()
      range.selectNodeContents(el)
      var sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
    }
  } catch (e) { return { ok: false, reason: String(e) } }
  return { ok: true, tag: el.tagName.toLowerCase() }
})