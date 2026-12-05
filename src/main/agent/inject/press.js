/**
 * 智能点击（press.js）——在页面内定位目标元素、诊断可达性，并按需在 DOM 层派发完整的指针事件序列。
 *
 * 背景：CDP Input.dispatchMouseEvent 走的是真实命中测试（hit-test），
 *       只要目标被遮罩/浮层/兄弟层盖住（纷享销客弹层留下的 .ui-mask 就是典型），
 *       点击就会打到遮挡物上，表现为「点了没反应」，而且没有任何报错。
 *       DOM 层 dispatchEvent 直接打到元素本身，不经过命中测试，因此可以绕过遮挡。
 *
 * 用法：(PRESS)(spec, mode, arg)
 *   spec = { ref?: 'e12', selector?: '.cls', index?: 0 }
 *   mode = 'probe' | 'dom' | 'jquery' | 'react' | 'keyboard' | 'parent-dom'
 *   arg  = parent-dom 时的向上层数（默认 1）
 */
(function (spec, mode, arg) {
  function visible(el) {
    try {
      var r = el.getBoundingClientRect()
      if (r.width < 2 || r.height < 2) return false
      var cs = getComputedStyle(el)
      return cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) !== 0
    } catch (e) { return false }
  }

  function pick() {
    if (spec && spec.ref) {
      var byRef = null
      try { byRef = document.querySelector('[data-fxk-ref="' + spec.ref + '"]') } catch (e) { byRef = null }
      if (byRef) return byRef
    }
    if (spec && spec.selector) {
      var list = []
      try { list = document.querySelectorAll(spec.selector) } catch (e) { return null }
      var want = typeof spec.index === 'number' ? spec.index : -1
      if (want >= 0 && list[want] && visible(list[want])) return list[want]
      var firstVis = null
      for (var i = 0; i < list.length; i++) {
        if (visible(list[i])) { firstVis = list[i]; break }
      }
      if (firstVis) return firstVis
      if (want >= 0 && list[want]) return list[want]
      if (list.length) return list[0]
    }
    return null
  }

  // 元素本身尺寸为 0 时（如纯定位辅助层），向上找第一个有尺寸的祖先
  function measurable(el) {
    var cur = el
    for (var i = 0; i < 4 && cur; i++) {
      var r = cur.getBoundingClientRect()
      if (r.width >= 2 && r.height >= 2) return cur
      cur = cur.parentElement
    }
    return el
  }

  function describe(el) {
    if (!el) return null
    var id = el.id ? '#' + el.id : ''
    var cls = String(el.className || '').split(/\s+/).filter(Boolean).slice(0, 2).join('.')
    return el.tagName.toLowerCase() + id + (cls ? '.' + cls : '')
  }

  function mkPointer(type, x, y, buttons) {
    var init = {
      bubbles: true, cancelable: true, composed: true,
      clientX: x, clientY: y, screenX: x, screenY: y,
      button: 0, buttons: buttons,
      pointerId: 1, pointerType: 'mouse', isPrimary: true,
      width: 1, height: 1, pressure: buttons ? 0.5 : 0
    }
    try { return new PointerEvent(type, init) } catch (e) {
      try { return new MouseEvent(type, init) } catch (e2) { return null }
    }
  }

  function mkMouse(type, x, y, buttons) {
    var init = {
      bubbles: true, cancelable: true, composed: true,
      clientX: x, clientY: y, screenX: x, screenY: y,
      button: 0, buttons: buttons, detail: 1, view: window
    }
    try { return new MouseEvent(type, init) } catch (e) { return null }
  }

  var el = pick()
  if (!el) return { ok: false, reason: '元素未找到', spec: spec || null }

  var boxEl = measurable(el)
  try { el.scrollIntoView({ block: 'center', inline: 'center' }) } catch (e) {}
  var r = boxEl.getBoundingClientRect()
  if ((r.width < 2 || r.height < 2) && boxEl !== el) r = el.getBoundingClientRect()
  var cx = r.left + r.width / 2
  var cy = r.top + r.height / 2

  // 真实命中测试：找到坐标点上层叠顺序里第一个真正能接收事件的元素
  var stack = []
  try { stack = document.elementsFromPoint(cx, cy) || [] } catch (e) { stack = [] }
  if (!stack.length) {
    var one = document.elementFromPoint(cx, cy)
    if (one) stack = [one]
  }
  var effective = null
  for (var s = 0; s < stack.length; s++) {
    var pe = 'auto'
    try { pe = getComputedStyle(stack[s]).pointerEvents } catch (e) { pe = 'auto' }
    if (pe === 'none') continue
    effective = stack[s]
    break
  }
  var selfHit = !!(effective && (effective === el || el.contains(effective) || boxEl.contains(effective)))
  var inView = r.top >= -1 && r.left >= -1 &&
    r.bottom <= (window.innerHeight || 0) + 1 && r.right <= (window.innerWidth || 0) + 1

  var info = {
    ok: true,
    rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
    text: String(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '')
      .replace(/\s+/g, ' ').trim().slice(0, 80),
    tag: el.tagName.toLowerCase(),
    selfHit: selfHit,
    inView: inView,
    hit: effective ? describe(effective) : null,
    blockedBy: selfHit ? null : (effective ? describe(effective) : 'none')
  }
  if (mode === 'probe' || !mode) return info

  var fired = []
  if (mode === 'dom' || mode === 'parent-dom') {
    var target = el
    if (mode === 'parent-dom') {
      var steps = Math.max(1, Number(arg) || 1)
      for (var k = 0; k < steps && target.parentElement; k++) target = target.parentElement
    }
    var seq = [
      ['pointerover', mkPointer('pointerover', cx, cy, 0)],
      ['pointerenter', mkPointer('pointerenter', cx, cy, 0)],
      ['pointermove', mkPointer('pointermove', cx, cy, 0)],
      ['pointerdown', mkPointer('pointerdown', cx, cy, 1)],
      ['mousedown', mkMouse('mousedown', cx, cy, 1)],
      ['focus', null],
      ['pointerup', mkPointer('pointerup', cx, cy, 0)],
      ['mouseup', mkMouse('mouseup', cx, cy, 0)],
      ['click', mkMouse('click', cx, cy, 0)]
    ]
    for (var i = 0; i < seq.length; i++) {
      var name = seq[i][0]
      var evt = seq[i][1]
      try {
        if (!evt) {
          if (typeof target.focus === 'function') target.focus()
        } else {
          target.dispatchEvent(evt)
        }
        fired.push(name)
      } catch (e) {
        fired.push(name + '!err')
      }
    }
    return { ok: true, via: mode === 'parent-dom' ? 'parent-dom' : 'dom-pointer', fired: fired, info: info }
  }

  if (mode === 'jquery') {
    var jq = window.jQuery || window.$ || null
    if (!jq) return { ok: false, reason: '页面没有 jQuery', info: info }
    try { jq(el).trigger('mousedown').trigger('mouseup').trigger('click') } catch (e) {
      return { ok: false, reason: 'jQuery trigger 失败: ' + e.message, info: info }
    }
    return { ok: true, via: 'jquery', fired: ['mousedown', 'mouseup', 'click'], info: info }
  }

  if (mode === 'react') {
    var rk = null
    try {
      rk = Object.keys(el).filter(function (k) { return /^__reactProps\$/.test(k) })[0] || null
    } catch (e) { rk = null }
    if (!rk) return { ok: false, reason: '元素上没有 React props', info: info }
    var props = el[rk] || {}
    var handler = props.onClick || props.onMouseDown || props.onMouseUp || null
    if (typeof handler !== 'function') return { ok: false, reason: 'React props 里没有 onClick/onMouseDown', info: info }
    try {
      handler({ target: el, currentTarget: el, type: 'click', button: 0, bubbles: true,
        preventDefault: function () {}, stopPropagation: function () {},
        nativeEvent: mkMouse('click', cx, cy, 0), isTrusted: false })
    } catch (e) {
      return { ok: false, reason: 'React onClick 调用失败: ' + e.message, info: info }
    }
    return { ok: true, via: 'react-props', fired: ['onClick(react)'], info: info }
  }

  if (mode === 'keyboard') {
    try { if (typeof el.focus === 'function') el.focus() } catch (e) {}
    var keys = ['ArrowDown', 'ArrowDown', 'Enter']
    var codes = [40, 40, 13]
    for (var j = 0; j < keys.length; j++) {
      try {
        ;(['keydown', 'keyup']).forEach(function (ty) {
          var ke = new KeyboardEvent(ty, {
            bubbles: true, cancelable: true,
            key: keys[j], code: keys[j], keyCode: codes[j], which: codes[j], view: window
          })
          el.dispatchEvent(ke)
        })
        fired.push(keys[j])
      } catch (e) {
        fired.push(keys[j] + '!err')
      }
    }
    return { ok: true, via: 'keyboard', fired: fired, info: info }
  }

  return { ok: false, reason: '未知模式: ' + mode, info: info }
})
