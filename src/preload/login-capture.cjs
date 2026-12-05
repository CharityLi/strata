// 登录表单捕获 preload：注入到每个 <webview>。
// 只做两件事：①识别用户名/密码框 ②在"确实提交了登录"时把值报给主进程。
// 不写 DOM、不改页面、不存任何东西。
const { ipcRenderer } = require('electron')

const seen = new Set()
let pending = null
let pendingAt = 0
let lastHref = ''

const vis = (el) => {
  if (!el) return false
  try {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return false
    const s = getComputedStyle(el)
    return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0'
  } catch { return false }
}

const inputs = () => Array.from(document.querySelectorAll('input'))

/** 认出当前登录表单：返回 {mode, accountEl, usernameEl, passwordEl} */
function detectForm() {
  const pwList = inputs().filter((i) => i.type === 'password' && vis(i))
  const passwordEl = pwList[0]
  if (!passwordEl) return null

  // 纷享：手机号/邮箱模式
  const phone = document.querySelector('input[name="phoneNumber"]')
  if (phone && vis(phone)) return { mode: 'phone', accountEl: null, usernameEl: phone, passwordEl }

  // 纷享：企业账号 + 个人账号模式
  const byPh = (re) => inputs().find((i) => vis(i) && re.test(i.placeholder || ''))
  const ent = byPh(/企业账号/)
  const personal = byPh(/个人账号/)
  if (ent && personal) return { mode: 'enterprise', accountEl: ent, usernameEl: personal, passwordEl }

  // 通用启发式：同一表单里找用户名框
  const scope = passwordEl.form || passwordEl.closest('form') || document
  const texts = Array.from(scope.querySelectorAll('input')).filter(
    (i) => vis(i) && i !== passwordEl && ['text', 'email', 'tel', ''].includes(i.type)
  )
  const usernameEl =
    texts.find((i) => /user|account|email|phone|mobile|login|账号|帳號|邮箱|手機|手机/i.test((i.name || '') + (i.id || '') + (i.placeholder || '') + (i.autocomplete || ''))) ||
    texts[texts.length - 1] ||
    null
  if (!usernameEl) return null
  return { mode: 'generic', accountEl: null, usernameEl, passwordEl }
}

function snapshot() {
  const f = detectForm()
  if (!f) return null
  const username = String(f.usernameEl?.value || '').trim()
  const password = String(f.passwordEl?.value || '')
  if (!username || !password) return null
  return {
    mode: f.mode,
    account: String(f.accountEl?.value || '').trim(),
    username,
    password,
    host: location.host,
    origin: location.origin,
    url: location.href,
    pageTitle: document.title,
  }
}

const grab = () => {
  const s = snapshot()
  if (s) { pending = s; pendingAt = Date.now() }
  return !!s
}

function send(reason) {
  if (!pending) return
  const s = pending
  pending = null
  const key = [s.host, s.mode, s.account, s.username, s.password].join('\u0001')
  if (seen.has(key)) return
  seen.add(key)
  try { ipcRenderer.invoke('fxk:login:capture', { ...s, reason, at: Date.now() }) } catch {}
}

const hasVisiblePassword = () => inputs().some((i) => i.type === 'password' && vis(i))

// ---- 点击账号/密码框：弹出「已保存的账号」建议（2026-11-07 鱼仔，类似 Edge）----
// 背景：此前 preload 每 1.5s 请主进程给"任何站点"自动填密码，加上主进程按 host 借用别的容器
// 的密码，导致打开页面就被乱填。现在非纷享站点一律不自动填，改成用户点输入框 → 选账号 → 填一次。
const SUG_ID = 'fxk-cred-suggest'
let sugBox = null
let sugFor = null
let sugOpenedAt = 0
let sugTimer = 0
// 刚点选过一条账号后短暂抑制，避免"填完立刻又弹出来"
let sugSuppressUntil = 0

function sugClose() {
  if (sugBox && sugBox.parentNode) sugBox.parentNode.removeChild(sugBox)
  sugBox = null
  sugFor = null
}

function sugPlace(box, el) {
  const r = el.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const w = Math.max(240, Math.min(360, Math.round(r.width) || 240))
  box.style.width = w + 'px'
  const left = Math.max(8, Math.min(Math.round(r.left), vw - w - 8))
  box.style.left = left + 'px'
  const h = box.offsetHeight || 0
  let top = Math.round(r.bottom) + 6
  if (top + h > vh - 8 && r.top - h - 6 > 8) top = Math.round(r.top) - h - 6
  box.style.top = Math.max(8, top) + 'px'
}

function sugOpen(el, items) {
  sugClose()
  try {
    const box = document.createElement('div')
    box.id = SUG_ID
    box.setAttribute('data-fxk', '1')
    Object.assign(box.style, {
      position: 'fixed', zIndex: '2147483647', boxSizing: 'border-box',
      background: '#fff', color: '#1f2329', border: '1px solid rgba(0,0,0,.12)',
      borderRadius: '10px', boxShadow: '0 10px 30px rgba(0,0,0,.18)', padding: '4px',
      font: '13px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif',
      maxHeight: '300px', overflowY: 'auto', userSelect: 'none',
    })
    // 阻止输入框失焦（很多站点的 blur 会收起下拉/清空联想）
    box.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation() }, true)

    const head = document.createElement('div')
    head.textContent = '已保存的账号'
    Object.assign(head.style, { padding: '4px 10px 6px', fontSize: '11px', color: '#8a9099', letterSpacing: '.02em' })
    box.appendChild(head)

    items.forEach((it) => {
      const row = document.createElement('div')
      Object.assign(row.style, {
        display: 'flex', alignItems: 'center', gap: '8px', padding: '7px 10px',
        borderRadius: '7px', cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden',
      })
      row.addEventListener('mouseenter', () => { row.style.background = 'rgba(0,0,0,.06)' })
      row.addEventListener('mouseleave', () => { row.style.background = 'transparent' })

      const av = document.createElement('span')
      const ch = String(it.username || '?').trim().charAt(0).toUpperCase() || '?'
      av.textContent = ch
      Object.assign(av.style, {
        flex: '0 0 auto', width: '22px', height: '22px', borderRadius: '50%',
        background: '#e8eaed', color: '#5f6368', fontSize: '12px', fontWeight: '600',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      })
      row.appendChild(av)

      const col = document.createElement('span')
      Object.assign(col.style, { display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: '0' })
      const main = document.createElement('span')
      main.textContent = it.username || '(未命名账号)'
      Object.assign(main.style, { overflow: 'hidden', textOverflow: 'ellipsis' })
      col.appendChild(main)
      const subTxt = [it.enterprise, it.account].filter(Boolean).join(' · ')
      if (subTxt) {
        const sub = document.createElement('span')
        sub.textContent = subTxt
        Object.assign(sub.style, { fontSize: '11px', color: '#8a9099', overflow: 'hidden', textOverflow: 'ellipsis' })
        col.appendChild(sub)
      }
      row.appendChild(col)

      row.addEventListener('click', () => {
        sugSuppressUntil = Date.now() + 1800
        sugClose()
        try { ipcRenderer.invoke('fxk:cred:suggest-fill', { entryId: it.id }) } catch {}
      })
      box.appendChild(row)
    })

    const foot = document.createElement('div')
    foot.textContent = '管理已保存的密码…'
    Object.assign(foot.style, { padding: '6px 10px', marginTop: '2px', borderTop: '1px solid rgba(0,0,0,.07)', color: '#1a73e8', cursor: 'pointer', fontSize: '12px' })
    foot.addEventListener('click', () => {
      sugClose()
      try { ipcRenderer.sendToHost('fxk-open-cred-manager') } catch {}
    })
    box.appendChild(foot)

    ;(document.body || document.documentElement).appendChild(box)
    sugPlace(box, el)
    sugBox = box
    sugFor = el
    sugOpenedAt = Date.now()
  } catch {}
}

function sugTargetOf(ev) {
  try {
    const path = ev.composedPath ? ev.composedPath() : []
    for (const n of path) if (n && n.tagName === 'INPUT') return n
  } catch {}
  const t = ev.target
  if (t && t.closest) { const i = t.closest('input'); if (i) return i }
  return null
}

const SUG_TYPES = ['', 'text', 'email', 'tel', 'password']

/** 只对"像登录账号"的框弹建议，搜索框/地址栏/评论框一律不管（否则到处乱弹） */
function sugWanted(el) {
  if (!el) return false
  const type = String(el.type || '').toLowerCase()
  if (!SUG_TYPES.includes(type)) return false
  if (type === 'password') return true
  const f = detectForm()
  if (f && (f.usernameEl === el || f.accountEl === el)) return true
  const hint = [el.autocomplete, el.name, el.id, el.placeholder].join(' ')
  if (/search|搜索|查询|comment|评论|message/i.test(hint)) return false
  return /username|email|account|login|账号|帳號|邮箱|手機|手机|用户名/i.test(hint)
}

function sugRequest(el) {
  if (Date.now() < sugSuppressUntil) return
  if (!sugWanted(el)) return
  if (el.readOnly || el.disabled) return
  clearTimeout(sugTimer)
  sugTimer = setTimeout(async () => {
    let r = null
    try { r = await ipcRenderer.invoke('fxk:cred:suggest', { url: location.href }) } catch { return }
    if (!r || !r.ok || !r.items || !r.items.length) { sugClose(); return }
    if (!el.isConnected) return
    if (!sugWanted(el)) return
    sugOpen(el, r.items)
  }, 120)
}

document.addEventListener('pointerdown', (ev) => {
  if (sugBox && (sugBox === ev.target || sugBox.contains(ev.target))) return
  const el = sugTargetOf(ev)
  if (sugBox && el !== sugFor) sugClose()
  if (el) sugRequest(el)
}, true)

document.addEventListener('focusin', (ev) => {
  const el = sugTargetOf(ev)
  if (el && Date.now() - sugOpenedAt > 400) sugRequest(el)
}, true)

document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') sugClose() }, true)
window.addEventListener('scroll', () => sugClose(), true)
// 视口真变化才收起：截图/1px 抖动不算（否则外部截图工具一碰就把下拉关掉）
let sugWinW = window.innerWidth, sugWinH = window.innerHeight
window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight
  const moved = Math.abs(w - sugWinW) > 4 || Math.abs(h - sugWinH) > 4
  sugWinW = w; sugWinH = h
  if (moved) sugClose()
}, true)
window.addEventListener('blur', () => sugClose())

// 1) 传统表单提交
document.addEventListener('submit', () => { grab(); setTimeout(() => send('submit'), 80) }, true)

// 2) 点登录按钮（SPA 走 XHR，不触发 submit）
document.addEventListener('click', (ev) => {
  const t = ev.target && ev.target.closest ? ev.target.closest('button,[type=submit],a,div,span') : null
  if (!t) return
  const txt = (t.innerText || t.value || '').trim()
  if (!/^(登\s*录|登入|登录|sign ?in|log ?in|next|下一步|确定|submit)$/i.test(txt)) return
  if (!grab()) return
  // 登录成功后页面会换掉登录框（甚至整页跳转）；等 2.5 秒再确认一次
  setTimeout(() => { if (pending && !hasVisiblePassword()) send('click') }, 2500)
}, true)

// 3) 密码框里按回车
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter') return
  const t = ev.target
  if (!t || t.type !== 'password') return
  if (!grab()) return
  setTimeout(() => { if (pending && !hasVisiblePassword()) send('enter') }, 2500)
}, true)

// 4) 页面要走了 = 一定提交过登录
window.addEventListener('pagehide', () => send('pagehide'))
window.addEventListener('beforeunload', () => send('beforeunload'))

// 5) 兜底：URL 变了（SPA 也是整页跳），说明登录表单那一页已经过去
lastHref = location.href
setInterval(() => {
  if (location.href === lastHref) return
  lastHref = location.href
  if (pending && Date.now() - pendingAt < 120000) send('navigate')
}, 700)

// 6) 页面上冒出登录框就请主进程补一次自动登录（掉登录时 URL 有时不变）
//    只在密码框为空时请求：自动填充成功后 value 非空，就不会反复触发（避免反复试错锁账号）
let needAt = 0
let needCount = 0
function askAutoLogin() {
  if (needCount >= 6) return
  // 2026-11-07 鱼仔：自动填充只留给纷享；其它站点等用户点输入框弹建议，不再主动请求
  if (!/^https?:\/\/([^/]+\.)?fxiaoke\.com(\/|$|:)/i.test(location.href)) return
  const pw = inputs().find((i) => i.type === 'password' && vis(i))
  if (!pw || String(pw.value || '') !== '') return
  const now = Date.now()
  if (now - needAt < 8000) return
  needAt = now
  needCount++
  try { ipcRenderer.invoke('fxk:login:need', { url: location.href }) } catch {}
}
setInterval(askAutoLogin, 1500)

// ⌘/Ctrl + 滚轮缩放：页面侧是拿到 wheel 的最早一站，比主进程 before-mouse-event 可靠
// （实测 CDP/sendInputEvent 的 wheel 都到不了主进程的 before-mouse-event，只有 DOM 一定能收到）。
// 只做「拦住 + 上报方向」，缩放本身由主进程统一处理。
let lastWheelAt = 0
window.addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return
  try { e.preventDefault() } catch {}
  const now = Date.now()
  // 触控板/惯性滚动一个动作会拆成很多 wheel 事件，冷却 120ms 免得一下冲到 30%
  if (now - lastWheelAt < 120) return
  lastWheelAt = now
  try { ipcRenderer.sendToHost('fxk-zoom-wheel', (e.deltaY || 0) < 0 ? 'in' : 'out') } catch {}
}, { capture: true, passive: false })

// ---- 通行证 / passkey（鱼仔 m17766）----
// macOS 上平台认证器（Touch ID / iCloud 钥匙串）要求 Apple 受限 entitlement
// com.apple.developer.web-browser.public-key-credential，自签名客户端拿不到，
// isUserVerifyingPlatformAuthenticatorAvailable() 恒为 false → 站点点击后静默失败。
// 这里只做两件事：把失败上报壳层、点击「通行证」按钮后 1.8 秒没有任何 WebAuthn 调用也上报。
let lastCredAt = 0
function reportPasskey(kind, err) {
  const name = String((err && err.name) || '')
  if (!/NotAllowedError|NotSupportedError|SecurityError|UnknownError|AbortError/.test(name)) return
  try { ipcRenderer.sendToHost('fxk-passkey-fail', { kind, name }) } catch {}
}
// Electron 里 WebAuthn 请求没有 Chromium 那套原生 UI，平台认证器又不可用，
// 结果往往是 promise 永远挂起（用户看到的就是「点了没反应、一直转圈」）。
// 这里加 1.6 秒挂起监测，主动上报，让壳层弹出替代方案。
let lastHangAt = 0
function reportHang(kind) {
  const now = Date.now()
  if (now - lastHangAt < 8000) return
  lastHangAt = now
  try { ipcRenderer.sendToHost('fxk-passkey-hang', { kind }) } catch {}
}
function watchHang(kind, p) {
  const t = setTimeout(() => reportHang(kind), 1600)
  const clear = () => clearTimeout(t)
  p.then(clear, clear)
  return p
}
try {
  const c = navigator.credentials
  if (c && typeof c.get === 'function' && typeof c.create === 'function') {
    const _get = c.get.bind(c)
    const _create = c.create.bind(c)
    c.get = function (opt) { lastCredAt = Date.now(); return watchHang('get', _get(opt).catch((e) => { reportPasskey('get', e); throw e })) }
    c.create = function (opt) { lastCredAt = Date.now(); return watchHang('create', _create(opt).catch((e) => { reportPasskey('create', e); throw e })) }
  }
} catch {}

document.addEventListener('click', (ev) => {
  const t = ev.target && ev.target.closest ? ev.target.closest('button,a,div,span,li') : null
  if (!t) return
  const txt = String(t.innerText || '').trim()
  if (!/通行证|通行密钥|密钥登录|passkey|安全密钥|security key|另一台设备|another device|use a passkey/i.test(txt)) return
  const href = location.href
  const at = Date.now()
  setTimeout(() => {
    if (lastCredAt > at) return           // 真的调了 WebAuthn，不算"没反应"
    if (location.href !== href) return    // 已经跳走了，说明走的是别的方式
    // 主世界已经报过 hang/fail 就不用再报「没反应」了
    let pk = ''
    try { pk = document.documentElement.dataset.fxkPk || '' } catch {}
    if (/^(hang|fail):/.test(pk)) return
    try { ipcRenderer.sendToHost('fxk-passkey-unsupported', { text: txt.slice(0, 30) }) } catch {}
  }, 1800)
}, true)

// ---- 读取主世界（inject/passkey-watch.js）写下的 WebAuthn 结局并上报壳层 ----
// 隔离世界改不到页面世界的 navigator.credentials，只能在主世界打标记、这里轮询。
let lastPkKey = ''
setInterval(() => {
  let v = ''
  let at = ''
  try {
    v = document.documentElement.dataset.fxkPk || ''
    at = document.documentElement.dataset.fxkPkAt || ''
  } catch { return }
  if (!v) return
  const key = v + '@' + at
  if (key === lastPkKey) return
  lastPkKey = key
  if (v.indexOf('hang:') === 0) {
    try { ipcRenderer.sendToHost('fxk-passkey-hang', { kind: v.slice(5), from: 'dom' }) } catch {}
  } else if (v.indexOf('fail:') === 0) {
    try { ipcRenderer.sendToHost('fxk-passkey-fail', { kind: 'dom', name: v.slice(5) }) } catch {}
  }
}, 600)
