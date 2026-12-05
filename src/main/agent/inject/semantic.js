(function (target, cachedSelector, preferField, scope) {
  // scope：可选 CSS 选择器，把语义扫描限定在某个子树内。
  // 场景：列表页筛选栏与新建弹层同屏，只按文字匹配会点到筛选栏里的同名控件
  //（实测 "其他" 命中了筛选栏的「全部业务类型」）。给定 scope 后只在子树里找。
  var ROOT = document
  var scopeMissing = false
  if (scope) {
    try { ROOT = document.querySelector(scope) } catch (e) { ROOT = null }
    if (!ROOT) scopeMissing = true
  }
  function visible(el) {
    try {
      var r = el.getBoundingClientRect()
      if (r.width < 3 || r.height < 3) return false
      var cs = getComputedStyle(el)
      return cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) !== 0
    } catch (e) { return false }
  }
  function textOf(el) {
    return String(
      el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.value ||
      el.getAttribute('placeholder') || el.getAttribute('name') || ''
    ).replace(/\s+/g, ' ').trim()
  }
  function cssEscape(s) {
    return String(s).replace(/["\\]/g, '\\$&')
  }
  function makeSelector(el) {
    if (el.id) return '#' + el.id
    var attrs = ['data-testid', 'data-id', 'data-name', 'data-field', 'name', 'aria-label', 'title']
    for (var i = 0; i < attrs.length; i++) {
      var v = el.getAttribute(attrs[i])
      if (v && v.length < 60) return el.tagName.toLowerCase() + '[' + attrs[i] + '="' + cssEscape(v) + '"]'
    }
    // 退化为结构路径
    var parts = []
    var cur = el
    var depth = 0
    while (cur && cur.nodeType === 1 && depth < 6) {
      var tag = cur.tagName.toLowerCase()
      var parent = cur.parentElement
      if (!parent) { parts.unshift(tag); break }
      var idx = 0
      var sibs = parent.children
      for (var j = 0; j < sibs.length; j++) {
        if (sibs[j].tagName === cur.tagName) { idx++; if (sibs[j] === cur) break }
      }
      parts.unshift(tag + ':nth-of-type(' + idx + ')')
      cur = parent
      depth++
    }
    return parts.join(' > ')
  }

  function hit(el, mode) {
    try { el.scrollIntoView({ block: 'center', inline: 'center' }) } catch (e) {}
    var r = el.getBoundingClientRect()
    return {
      ok: true, mode: mode, selector: makeSelector(el), text: textOf(el).slice(0, 80),
      x: r.left, y: r.top, w: r.width, h: r.height
    }
  }

  if (scopeMissing) {
    return { ok: false, reason: '作用域「' + scope + '」在页面里没找到', scope: scope }
  }

  // 0) 字段优先：fill 传 preferField 时，先按「字段标签 → 该字段的输入控件」精确定位。
  //    页面同一 hash 下既有筛选栏又有表单弹层（例如列表页 + 新建弹层），
  //    只按文字匹配容易点到筛选栏的同名下拉，必须先认字段容器。
  if (preferField) {
    var rows = []
    try {
      rows = ROOT.querySelectorAll('[class*=f-g-item],[class*=form-item],[class*=field-item],[class*=item-wrap],[class*=f-cmpt],[class*=beecraft-col]')
    } catch (e) { rows = [] }
    var want = String(target).replace(/[\s*＊:：]/g, '')
    var firstField = null
    for (var ri = 0; ri < rows.length; ri++) {
      var row = rows[ri]
      if (!visible(row)) continue
      // 跳过字段容器内部的子元素（f-g-item-label / f-g-item-tit / f-g-item-span 的 class 也含 f-g-item）
      if (/(^|[\s-])(f-g-item-label|f-g-item-tit|f-g-item-span)/.test(String(row.className))) continue
      var labEl = row.querySelector('[class*=label],label')
      var lab = labEl ? String(labEl.innerText || '').replace(/[\s*＊:：]/g, '') : ''
      if (!lab) continue
      var cand = row.querySelector('input:not([type=hidden]):not([readonly]):not([disabled]),textarea,[contenteditable="true"]')
      if (!cand || !visible(cand) || cand.type === 'checkbox' || cand.type === 'radio') continue
      var exactField = lab === want || lab.indexOf(want) === 0 || want.indexOf(lab) === 0
      if (!exactField) continue
      if (!firstField) firstField = cand
      if (lab === want) { firstField = cand; break }
    }
    if (firstField) return hit(firstField, 'field')
  }

  // 1) 再试缓存的选择器
  if (cachedSelector) {
    try {
      var cached = ROOT.querySelector(cachedSelector)
      if (cached && visible(cached)) return hit(cached, 'cache')
    } catch (e) {}
  }

  // 2) 扫描页面
  var SEL = 'a,button,input,select,textarea,summary,[role],[tabindex],[onclick],[contenteditable="true"]'
  var nodes = []
  try { nodes = Array.prototype.slice.call(ROOT.querySelectorAll(SEL)) } catch (e) { nodes = [] }

  // 很多 SPA 用 <span class="crm-btn"> 当按钮，没有 role/onclick，
  // 靠 cursor:pointer 识别它们，否则"新建"这类按钮根本点不到。
  try {
    var extras = ROOT.querySelectorAll('span,div,i,em,li,label,b,strong')
    for (var k = 0; k < extras.length; k++) {
      var cand = extras[k]
      if (cand.children && cand.children.length > 2) continue
      var txt = (cand.innerText || '').trim()
      if (!txt || txt.length > 30) continue
      var cur = ''
      try { cur = getComputedStyle(cand).cursor } catch (e) { cur = '' }
      if (cur !== 'pointer') continue
      if (nodes.indexOf(cand) < 0) nodes.push(cand)
    }
  } catch (e) {}

  var exact = null, partial = null
  for (var i = 0; i < nodes.length; i++) {
    var el = nodes[i]
    if (!visible(el)) continue
    var t = textOf(el)
    if (!t) continue
    if (t === target && !exact) exact = el
    else if (!partial && t.indexOf(target) >= 0) partial = el
    if (exact) break
  }
  var found = exact || partial
  if (found) return hit(found, 'scan')

  return {
    ok: false, reason: '页面里没找到「' + target + '」',
    candidates: nodes.filter(visible).slice(0, 15).map(function (e) { return textOf(e).slice(0, 30) }).filter(Boolean)
  }
})