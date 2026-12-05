// GitHub 界面汉化注入脚本（由主进程 executeJavaScript 注入，仅在 github.com 生效）
// 设计：词表驱动的「无感汉化」——纯本地、零网络、无 loading；页面 DOM 一变就增量补翻；
// 右下角一个圆形「译」按钮指示开 / 关（默认开启），点一下切回英文。
// 词表在 github-i18n.dict.json，主进程注入时把 DICT 那一行的占位对象换成完整词表。
(() => {
  const host = location.hostname || ''
  if (!/(^|\.)github\.com$/i.test(host)) return
  const NS = '__fxkGithubI18n'
  const LS_KEY = 'fxk.github.i18n'
  const BTN_ID = 'fxk-i18n-btn'
  if (window[NS]) { try { window[NS].boot() } catch (e) {} ; return }

  const DICT = /*__FXK_DICT__*/{}

  const SKIP_TAGS = ['SCRIPT','STYLE','NOSCRIPT','TEXTAREA','CODE','PRE','KBD','SAMP','SVG','CANVAS','IFRAME']
  const SKIP_SEL = ['.markdown-body','.comment-body','.blob-code','.react-code-text','.js-file-line','.highlight','.cm-editor','.CodeMirror','.monaco-editor','[contenteditable="true"]','#' + BTN_ID,'.blob-wrapper','.file-box']

  let enabled = true
  let mo = null
  const store = new Map()          // TextNode -> { en, zh }
  const EX = Object.create(null)
  for (const k in DICT) EX[k] = DICT[k]

  function readPref () {
    try { const v = localStorage.getItem(LS_KEY); if (v === '0') return false; if (v === '1') return true } catch (e) {}
    return true
  }
  function writePref (on) { try { localStorage.setItem(LS_KEY, on ? '1' : '0') } catch (e) {} }

  function lookup (raw) {
    const s = String(raw || '').trim()
    if (!s || s.length > 90) return null
    const hit = EX[s.toLowerCase()]
    if (hit) return hit
    let m = /^(.*?)(\s+[\d,]+)$/.exec(s)               // "Issues 12"
    if (m) { const t = EX[m[1].toLowerCase()]; if (t) return t + m[2] }
    m = /^([\d,]+\s+)(.*)$/.exec(s)                    // "12 Open"
    if (m) { const t = EX[m[2].toLowerCase()]; if (t) return m[1] + t }
    return null
  }

  function isSkipped (el) {
    let n = el, depth = 0
    while (n && n.nodeType === 1 && depth < 24) {
      const tag = n.tagName
      if (tag && SKIP_TAGS.indexOf(tag) >= 0) return true
      for (let i = 0; i < SKIP_SEL.length; i++) { try { if (n.matches(SKIP_SEL[i])) return true } catch (e) {} }
      n = n.parentElement; depth++
    }
    return false
  }

  function doNode (node) {
    if (!node || node.nodeType !== 3) return
    const parent = node.parentElement
    if (!parent || parent.id === BTN_ID) return
    const cur = node.nodeValue
    if (!cur || !cur.trim()) return
    let rec = store.get(node)
    if (rec) {
      if (cur === rec.zh) return                              // 还是我们翻过的结果
      if (cur !== rec.en) { rec.en = cur; rec.zh = null }      // 页面换了内容
    } else {
      rec = { en: cur, zh: null }
    }
    const target = lookup(rec.en)
    if (!target) return
    if (isSkipped(parent)) return
    const lead = rec.en.match(/^\s*/)[0]
    const tail = rec.en.match(/\s*$/)[0]
    rec.zh = lead + target + tail
    node.nodeValue = rec.zh
    store.set(node, rec)
  }

  function doAttrs (el) {
    if (!el || el.nodeType !== 1) return
    if (el.id === BTN_ID) return
    for (const a of ['title', 'aria-label', 'placeholder']) {
      const v = el.getAttribute && el.getAttribute(a)
      if (!v) continue
      const t = lookup(v)
      if (!t) continue
      const key = '__fxkOrig_' + a
      if (!el[key]) el[key] = v
      try { el.setAttribute(a, t) } catch (e) {}
    }
  }

  function walk (root) {
    if (!root) return
    if (root.nodeType === 3) { doNode(root); return }
    if (root.nodeType !== 1) return
    if (root.id === BTN_ID) return
    if (isSkipped(root)) return
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null)
    let n
    while ((n = w.nextNode())) doNode(n)
    if (root.querySelectorAll) {
      const els = root.querySelectorAll('[title],[aria-label],[placeholder]')
      for (let i = 0; i < els.length; i++) doAttrs(els[i])
    }
  }

  let queue = []
  let qScheduled = false
  function flush () {
    qScheduled = false
    const batch = queue
    queue = []
    if (!enabled) return
    for (let i = 0; i < batch.length; i++) {
      const item = batch[i]
      try { if (item.attr) doAttrs(item.attr); else walk(item) } catch (e) {}
    }
  }
  function enqueue (item) {
    queue.push(item)
    if (qScheduled) return
    qScheduled = true
    if (window.requestIdleCallback) requestIdleCallback(flush, { timeout: 400 })
    else setTimeout(flush, 120)
  }

  function translateAll () {
    walk(document.body)
  }

  function revertAll () {
    for (const [node, rec] of store) {
      try { if (rec.zh && node.nodeValue === rec.zh) node.nodeValue = rec.en } catch (e) {}
    }
    store.clear()
    const els = document.querySelectorAll('[title],[aria-label],[placeholder]')
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      for (const a of ['title', 'aria-label', 'placeholder']) {
        const key = '__fxkOrig_' + a
        if (el[key] != null) { try { el.setAttribute(a, el[key]) } catch (e) {} }
      }
    }
  }

  function purge (root) {
    if (!root || root.nodeType !== 1 || store.size < 500) return
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null)
    let n
    while ((n = w.nextNode())) store.delete(n)
  }

  function observe () {
    if (mo) return
    mo = new MutationObserver((list) => {
      if (!enabled) return
      for (let i = 0; i < list.length; i++) {
        const m = list[i]
        if (m.type === 'childList') {
          for (const rm of m.removedNodes) { try { purge(rm) } catch (e) {} }
          for (const an of m.addedNodes) {
            if (an.nodeType === 1) { try { if ((an.textContent || '').trim()) enqueue(an) } catch (e) {} }
            else if (an.nodeType === 3) enqueue(an)
          }
        } else if (m.type === 'characterData') {
          const rec = store.get(m.target)
          if (!rec || m.target.nodeValue !== rec.zh) enqueue(m.target)
        } else if (m.type === 'attributes') {
          enqueue({ attr: m.target })
        }
      }
    })
    mo.observe(document.documentElement, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['title', 'aria-label', 'placeholder']
    })
  }

  // ---------------- 右下角「译」按钮 ----------------
  function makeBtn () {
    let b = document.getElementById(BTN_ID)
    if (b) return b
    b = document.createElement('div')
    b.id = BTN_ID
    b.style.cssText = [
      'position:fixed', 'right:16px', 'bottom:16px', 'z-index:2147483647',
      'width:34px', 'height:34px', 'border-radius:50%',
      'display:flex', 'align-items:center', 'justify-content:center',
      'cursor:pointer', 'user-select:none', 'color:#fff', 'opacity:.92',
      'font:600 14px/1 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif',
      'box-shadow:0 2px 10px rgba(0,0,0,.22)',
      'transition:transform .15s ease,opacity .15s ease'
    ].join(';')
    b.addEventListener('mouseenter', () => { b.style.transform = 'scale(1.08)'; b.style.opacity = '1' })
    b.addEventListener('mouseleave', () => { b.style.transform = 'scale(1)'; b.style.opacity = '.92' })
    b.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); setEnabled(!enabled) }, true)
    document.documentElement.appendChild(b)
    return b
  }

  function paintBtn () {
    const b = makeBtn()
    b.textContent = '译'
    if (enabled) {
      b.style.background = 'rgba(31,136,61,.94)'
      b.title = 'GitHub 界面已汉化 · 点击关闭'
    } else {
      b.style.background = 'rgba(110,118,129,.58)'
      b.title = 'GitHub 界面汉化已关闭 · 点击开启'
    }
    b.setAttribute('data-on', enabled ? '1' : '0')
  }

  function setEnabled (on) {
    enabled = !!on
    writePref(enabled)
    paintBtn()
    if (enabled) { translateAll(); observe() }
    else { if (mo) { mo.disconnect(); mo = null } revertAll() }
    return { enabled, nodes: store.size }
  }

  function boot () {
    enabled = readPref()
    paintBtn()
    if (enabled) { translateAll(); observe() }
    document.addEventListener('turbo:load', () => { if (enabled) translateAll() })
    window.addEventListener('popstate', () => { if (enabled) translateAll() })
    setInterval(() => { if (!document.getElementById(BTN_ID)) paintBtn() }, 2500)
  }

  window[NS] = {
    boot, setEnabled,
    get enabled () { return enabled },
    stats: () => ({ nodes: store.size, enabled, dict: Object.keys(EX).length })
  }
  try { boot() } catch (e) { console.warn('[fxk-i18n]', e) }
})();
