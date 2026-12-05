(function (ref) {
  function find(doc, ox, oy) {
    var el = null
    try { el = doc.querySelector('[data-fxk-ref="' + ref + '"]') } catch (e) { return null }
    if (el) {
      try { el.scrollIntoView({ block: 'center', inline: 'center' }) } catch (e) {}
      var r = el.getBoundingClientRect()
      return {
        x: r.left + ox, y: r.top + oy, w: r.width, h: r.height,
        tag: el.tagName.toLowerCase(),
        text: String(el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 120)
      }
    }
    var frames = doc.querySelectorAll('iframe')
    for (var i = 0; i < frames.length; i++) {
      var fd = null
      try { fd = frames[i].contentDocument } catch (e) { fd = null }
      if (!fd) continue
      var fr = frames[i].getBoundingClientRect()
      var hit = find(fd, ox + fr.left, oy + fr.top)
      if (hit) return hit
    }
    return null
  }
  return find(document, 0, 0)
})