(function (ref, text) {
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
  try { el.focus() } catch (e) {}
  var value = String(text == null ? '' : text)
  if (el.isContentEditable) {
    el.textContent = value
    try { el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value })) } catch (e) {}
    return { ok: true, mode: 'contenteditable', value: el.textContent }
  }
  var proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype
    : el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype
    : window.HTMLInputElement.prototype
  var desc = Object.getOwnPropertyDescriptor(proto, 'value')
  if (desc && desc.set) desc.set.call(el, value)
  else el.value = value
  try { el.dispatchEvent(new Event('input', { bubbles: true })) } catch (e) {}
  try { el.dispatchEvent(new Event('change', { bubbles: true })) } catch (e) {}
  return { ok: true, mode: 'value', value: el.value }
})