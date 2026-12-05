/**
 * 侧边栏壳的渲染逻辑（跑在独立的 WebContentsView 里）。
 *
 * 这里只画「图标条 + 面板头 + 添加/管理表单」，站点网页本身是主进程另开的原生视图，
 * 盖在 #view 那块区域上 —— 所以壳里永远不要在 #view 里画东西（画了也看不见）。
 * 表单需要盖住站点页时必须先让它让位：sb.sheet(true)。
 */
import { RAIL_W, HEAD_H, DEF_W, MIN_W, MAX_W } from '../shared/sidebar-const.js'

const $ = (id) => document.getElementById(id)
const sb = window.sb

// siteWidths：每个站点各自的面板宽度（主进程下发，{ siteId: px }）；没记过的站点回落到全局 width
let S = { open: false, width: 400, siteWidths: {}, activeId: null, sites: [], theme: { accent: 'blue', mode: 'light' } }
let site = { url: '', title: '', loading: false }
let sheetMode = null
/** 重命名弹层当前针对的站点 id */
let sheetTargetId = null
let drag = null
let tipTimer = 0
/** 站点 id -> 是否正在播放（主进程的 media 事件推过来，驱动图标右下角的小播放点） */
const playing = {}
/** 站点 id -> 页面是否在跑（主进程的 running 数组）：图标右下角的运行圆点靠它驱动 */
let liveIds = {}

// 尺寸常量的唯一真源在 src/shared/sidebar-const.js
document.documentElement.style.setProperty('--rail-w', RAIL_W + 'px')
document.documentElement.style.setProperty('--head-h', HEAD_H + 'px')

// ---------------------------------------------------------------- 主题

function applyTheme (t) {
  if (!t) return
  const root = document.documentElement
  root.dataset.accent = t.accent || 'blue'
  root.dataset.mode = t.mode === 'dark' ? 'dark' : 'light'
}

// ---------------------------------------------------------------- 渲染

function firstLetter (name) {
  const s = String(name || '?').trim()
  return s ? s.slice(0, 1).toUpperCase() : '?'
}

function paintLetter (s, el) {
  el.textContent = firstLetter(s.name)
  el.style.color = '#fff'
  el.style.background = s.color || 'var(--accent)'
  el.style.fontWeight = '700'
  el.style.fontSize = '12px'
}

/** 站点图标地址：优先用页面自己报的 favicon，退回到站点根目录的 favicon.ico */
function faviconOf (s) {
  if (s.favicon) return s.favicon
  try { return new URL(s.url).origin + '/favicon.ico' } catch { return '' }
}

function siteIcon (s, el) {
  const src = faviconOf(s)
  if (!src) { paintLetter(s, el); return }
  const img = document.createElement('img')
  img.alt = ''
  img.decoding = 'async'
  img.referrerPolicy = 'no-referrer'
  img.addEventListener('error', () => { el.textContent = ''; paintLetter(s, el) }, { once: true })
  img.src = src
  el.appendChild(img)
}

/** 刷新转圈只转 2.6 秒：页面自己的 isLoading() 不可靠（常驻长连接会让它一直是 true） */
let spinUntil = 0
function spinning () { return Date.now() < spinUntil }
function spinReload () {
  spinUntil = Date.now() + 2600
  renderRail()
  sb.nav({ action: 'reload' })
  setTimeout(() => { if (!spinning()) renderRail() }, 2700)
}

function railBtn (id, glyph, title) {
  const b = document.createElement('button')
  b.className = 'rbtn'
  b.id = id
  b.title = title
  b.textContent = glyph
  return b
}

function renderRail () {
  const rail = $('rail')
  rail.textContent = ''
  const cur = activeSite()

  // 0.5.42：面板标题栏去掉后，刷新 / 更多 / 收起挪到图标条顶部，只在展开时出现
  if (S.open) {
    const tops = document.createElement('div')
    tops.className = 'topacts'
    if (cur) {
      const reload = railBtn('btnReload', '⟳', spinning() ? '正在刷新…' : '刷新')
      // 不用 site.loading 驱动：抖音这类页面有常驻请求，isLoading() 会一直 true，转圈停不下来
      if (spinning()) reload.classList.add('spin')
      tops.appendChild(reload)
    }
    tops.appendChild(railBtn('btnClose', '✕', '收起 (Esc)'))
    rail.appendChild(tops)
    const sep = document.createElement('div')
    sep.className = 'sep'
    rail.appendChild(sep)
  }

  for (const s of S.sites) {
    const b = document.createElement('button')
    // 前 9 个站点在 title 里附上快捷键提示（主进程注册 Option+1..9）
    const idx = S.sites.indexOf(s)
    const hot = idx >= 0 && idx < 9 ? `（Option+${idx + 1}）` : ''
    // 0.5.48（鱼仔 m01838）：切走的站点继续在后台跑，只有右键「关闭网页」才真正停掉
    const live = !!liveIds[s.id]
    b.className = 'rbtn site' + (S.open && S.activeId === s.id ? ' on' : '') + (live ? ' live' : '') + (playing[s.id] ? ' playing' : '')
    b.title = s.name + hot + (live ? (playing[s.id] ? '（运行中 · 正在播放）' : '（运行中）') : '（未打开）')
    b.dataset.id = s.id
    const ico = document.createElement('span')
    ico.className = 'ico'
    siteIcon(s, ico)
    b.appendChild(ico)
    // 波次2.1-B2：未读红点胶囊（主进程未读解析下发，S.unread[site.id]）
    const unread = S.unread ? S.unread[s.id] : null
    if (unread) {
      const badge = document.createElement('span')
      badge.className = 'sb-badge'
      badge.textContent = unread
      b.appendChild(badge)
    }
    // 右下角的状态点：运行中是实心（在播时变绿并呼吸），没打开就是空心
    const dot = document.createElement('span')
    dot.className = 'run'
    b.appendChild(dot)
    rail.appendChild(b)
  }

  const grow = document.createElement('div')
  grow.className = 'grow'
  rail.appendChild(grow)

  rail.appendChild(railBtn('btnAdd', '＋', '添加网站'))
  // 0.5.47：⚙ 管理面板删掉（鱼仔 m01715「设置删了吧」），排序改长按拖拽、重命名/移除走右键菜单
}

function activeSite () {
  return S.sites.find((s) => s.id === S.activeId) || null
}

function setPanelWidth (w) {
  document.documentElement.style.setProperty('--panel-w', Math.round(w) + 'px')
}

/** 当前站点该显示多宽：站点自己记过就用它，没记过用全局默认宽度（主进程都算好了，这里只读数） */
function curW () {
  const own = S.activeId && S.siteWidths ? Number(S.siteWidths[S.activeId]) : 0
  return own > 0 ? own : S.width
}

/** 先本地记账再发 IPC：松手那一刻界面不该等主进程回包才算数，回包只是确认 */
function rememberW (w) {
  if (!S.siteWidths) S.siteWidths = {}
  if (S.activeId) S.siteWidths[S.activeId] = w
  else S.width = w
}

function renderPanel () {
  const panel = $('panel')
  panel.hidden = !S.open
  // 拖动中不要跟随状态回包重设宽度：那会把用户正拖着的手感拽回去（main 的 push 可能由别的窗口触发）
  if (!drag) setPanelWidth(curW())
  $('empty').hidden = !(S.open && !S.sites.length)
}

function isCurrentSite (s) {
  try { return site.url && s.url && new URL(site.url).hostname.replace(/^www\./, '') === new URL(s.url).hostname.replace(/^www\./, '') } catch { return false }
}

function render () {
  applyTheme(S.theme)
  // 运行中的站点随状态一起下发（主进程的 running 数组），每次整体同步即可
  liveIds = {}
  for (const id of (S.running || [])) liveIds[id] = true
  renderRail()
  renderPanel()
  if (sheetMode) renderSheet()
}

// ---------------------------------------------------------------- 交互

function toggle (open, source) {
  const next = typeof open === 'boolean' ? open : !S.open
  S.open = next
  // source 只用来告诉主进程「这一下点的是图标条上的站点按钮」：
  // 若窗口刚从后台被点回来，主进程会把收起改成「回来并聚焦站点」，返回的 st 会把 open 覆盖回去
  sb.toggle(next, source).then((st) => { if (st) { S = { ...S, ...st }; render() } })
}

$('rail').addEventListener('click', (e) => {
  // 长按拖拽松手后紧跟的这次 click 不算点击，否则排完序就把面板展开了
  if (suppressClick) { suppressClick = false; return }
  const btn = e.target.closest('button')
  if (!btn) return
  if (btn.id === 'btnAdd') { openSheet('add'); return }
  if (btn.id === 'btnReload') { spinReload(); return }
  if (btn.id === 'btnClose') { closeSheet(); toggle(false); return }
  const id = btn.dataset.id
  if (!id) return
  closeSheet()
  // 点已展开的当前站 = 收起；其余都是切过去。
  // 但「从别的窗口点回来」的那一击不算收起 —— 窗口刚不刚被唤醒只有主进程知道，
  // 所以要把来源报上去，由它决定是收起还是把焦点交回站点页。
  if (S.open && S.activeId === id) { toggle(false, 'rail-icon'); return }
  S.open = true
  S.activeId = id
  sb.activate(id).then((st) => { if (st) { S = { ...S, ...st }; render() } })
})

/** 表单是壳里的 DOM，而站点页是原生视图、永远盖在壳之上 ——
 *  表单开着的时候必须让站点页临时让位，否则看得见壳里的东西也点不到。 */
function syncOverlay () {
  sb.sheet(!!sheetMode)
}

/**
 * 站点图标的右键菜单交给主进程弹原生菜单（Menu.popup）：
 * 壳里的 DOM 菜单会被原生站点视图整块盖住（一弹就白屏），位置也会横向偏 46px。
 * 原生菜单还顺带解决了「面板收起时右键也要能弹」——图标条常驻，不用先展开。
 */
$('rail').addEventListener('contextmenu', (e) => {
  const b = e.target.closest('.rbtn.site')
  if (!b || !b.dataset.id) return
  e.preventDefault()
  sb.siteMenu(b.dataset.id, { x: e.clientX, y: e.clientY })
})

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  if (sheetMode) { closeSheet(); return }
  toggle(false)
})

// ---------------------------------------------------------------- 拖拽调宽

$('grip').addEventListener('mousedown', (e) => {
  // 从「当前站点的宽度」起拖：每站点各记一份，不能拿全局默认值当起点
  const startW = curW()
  drag = { startX: e.screenX, startW, x: startW }
  document.body.classList.add('dragging')
  const tip = $('tip')
  tip.hidden = false
  tip.textContent = startW + ' px'
  // 拖拽期间把壳视图铺满窗口，否则鼠标往左拖出面板就收不到 mousemove（表现为拖不动）
  sb.drag(true)
  sb.log('grip-down screenX=' + e.screenX + ' width=' + startW)
  e.preventDefault()
})

let raf = 0
window.addEventListener('mousemove', (e) => {
  if (!drag) return
  const raw = Math.round(drag.startW - (e.screenX - drag.startX))
  const lim = Math.max(MIN_W, Math.min(MAX_W, innerWidth - RAIL_W - 60)) // 拖拽期壳铺满窗口，innerWidth 就是窗口宽
  const w = Math.max(MIN_W, Math.min(lim, raw))
  drag.x = w
  drag.raw = raw
  if ((drag.moves = (drag.moves || 0) + 1) <= 3) sb.log('grip-move#' + drag.moves + ' screenX=' + e.screenX + ' w=' + w + ' raw=' + raw)
  setPanelWidth(w) // 面板边缘实时跟手
  const tip = $('tip')
  tip.textContent = raw + ' px'
  if (raw < MIN_W) tip.textContent = raw + ' px · 松手收起'
  if (raf) return
  raf = requestAnimationFrame(() => {
    raf = 0
    if (drag) sb.resize(drag.x, S.activeId) // 带 siteId：实时跟手也记在当前站点名下
  })
})

window.addEventListener('mouseup', () => {
  if (!drag) return
  const w = drag.x
  const raw = drag.raw
  drag = null
  document.body.classList.remove('dragging')
  $('tip').hidden = true
  sb.log('grip-up w=' + w + ' raw=' + raw)
  sb.drag(false) // 壳视图恢复成只有 rail + 面板那一条
  if (raw < MIN_W) { S.open = false; sb.resize(curW(), S.activeId); toggle(false); return }
  const wW = Math.max(MIN_W, Math.min(Math.max(MIN_W, Math.min(MAX_W, innerWidth - RAIL_W - 100)), w))
  rememberW(wW)
  setPanelWidth(wW)
  sb.resize(wW, S.activeId) // 落盘（主进程 200ms 防抖）+ 让主进程按新宽度重排
})

// 双击手柄复位成默认宽度（只复位当前站点，不影响其它站点各自记的宽度）
$('grip').addEventListener('dblclick', () => {
  rememberW(DEF_W)
  setPanelWidth(DEF_W)
  sb.resize(DEF_W, S.activeId)
})

// ---------------------------------------------------------------- 弹层（添加 / 重命名）
// 0.5.47（鱼仔 m01715「新增按钮一个小弹层即可，跟随网页弹层大小太丑了UI」）：
// 弹层不再铺满面板 —— 就是贴在图标条左侧的一张小卡片。打开时主进程把壳向左扩，
// 站点视图让位（sb.sheet(true)），背景加一层透明遮罩，点外面或 Esc 直接关。

function openSheet (mode, id) {
  sheetMode = mode
  sheetTargetId = id || null
  $('scrim').hidden = false
  const sheet = $('sheet')
  sheet.hidden = false
  renderSheet()
  syncOverlay()
  setTimeout(() => {
    if (mode === 'rename') { const i = $('fRename'); if (i) { i.focus(); i.select() } }
    else { try { $('fName')?.focus() } catch {} }
  }, 30)
}

function closeSheet () {
  if (!sheetMode && $('sheet').hidden) return
  sheetMode = null
  sheetTargetId = null
  const sheet = $('sheet')
  sheet.hidden = true
  sheet.textContent = ''
  $('scrim').hidden = true
  syncOverlay()
}

/** 弹层右上角的关闭叉 */
function sheetCloseBtn () {
  const b = el('button', 'sheetx', '✕')
  b.title = '关闭'
  b.addEventListener('click', closeSheet)
  return b
}

function el (tag, cls, text) {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text != null) n.textContent = text
  return n
}

function renderSheet () {
  const sheet = $('sheet')
  sheet.textContent = ''
  if (sheetMode === 'rename') renderRename(sheet)
  else renderAdd(sheet)
}

function renderAdd (sheet) {
  sheet.appendChild(sheetCloseBtn())
  sheet.appendChild(el('h3', null, '添加网站'))

  const name = el('input')
  name.id = 'fName'
  name.placeholder = '名称，如 抖音'
  const url = el('input')
  url.id = 'fUrl'
  url.placeholder = '网址，如 https://www.douyin.com/'
  sheet.appendChild(name)
  sheet.appendChild(url)
  // 行内错误行（t49 S05）：fUrl 下面一行红字，替代原来的 alert()。
  // aria-describedby 让读屏在聚焦输入框时把错误一起念出来。
  const err = el('div', 'sheet-err')
  err.id = 'fUrlErr'
  err.hidden = true
  sheet.appendChild(err)
  url.setAttribute('aria-describedby', 'fUrlErr')

  const sugg = [
    { name: '抖音', url: 'https://www.douyin.com/' },
    { name: '小红书', url: 'https://www.xiaohongshu.com/explore' },
    { name: 'B站', url: 'https://www.bilibili.com/' },
    { name: '微信读书', url: 'https://weread.qq.com/' },
  ].filter((s) => !S.sites.some((x) => x.url.replace(/\/$/, '') === s.url.replace(/\/$/, '')))

  if (sugg.length) {
    const bar = el('div', 'chipbar')
    for (const s of sugg) {
      const c = el('button', 'chip', s.name)
      c.addEventListener('click', () => { name.value = s.name; url.value = s.url; url.focus() })
      bar.appendChild(c)
    }
    sheet.appendChild(bar)
  }

  const row = el('div', 'row')
  const ok = el('button', 'btn', '添加')
  const cancel = el('button', 'btn ghost', '取消')
  ok.addEventListener('click', () => submitAdd(name.value.trim(), url.value.trim()))
  cancel.addEventListener('click', closeSheet)
  row.appendChild(ok)
  row.appendChild(cancel)
  sheet.appendChild(row)

  url.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAdd(name.value.trim(), url.value.trim()) })
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') url.focus() })
}

/** 行内错误提示（t49 S05）：取代 alert()。
 *  文案一律用主进程 fxk:sb:add 返回的 error —— 网址合法性只在主进程判一次，
 *  前端不复制一份规则（两份规则迟早分叉，用户就会看到「前端说行、后端说不行」）。 */
function showSheetErr (msg) {
  const box = $('fUrlErr')
  const u = $('fUrl')
  if (!box) return
  box.textContent = msg || ''
  box.hidden = !msg
  if (u) {
    if (msg) { u.setAttribute('aria-invalid', 'true'); u.focus() }
    else u.removeAttribute('aria-invalid')
  }
}

function submitAdd (name, url) {
  if (!url) { showSheetErr('请填写网址'); return }
  showSheetErr('')
  sb.add({ name, url }).then((r) => {
    if (!r || !r.ok) { showSheetErr((r && r.error) || '添加失败'); return }
    S = { ...S, ...r.state }
    closeSheet()
    render()
  })
}

function renderRename (sheet) {
  const s = S.sites.find((x) => x.id === sheetTargetId)
  if (!s) { closeSheet(); return }
  sheet.appendChild(sheetCloseBtn())
  sheet.appendChild(el('h3', null, '重命名'))
  const input = el('input')
  input.id = 'fRename'
  input.value = s.name
  sheet.appendChild(input)

  const commit = () => {
    const v = input.value.trim()
    if (!v || v === s.name) { closeSheet(); return }
    sb.rename(s.id, v).then((st) => { closeSheet(); if (st) { S = { ...S, ...st }; render() } })
  }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit()
    if (e.key === 'Escape') { e.stopPropagation(); closeSheet() }
  })

  const row = el('div', 'row')
  const ok = el('button', 'btn', '保存')
  const cancel = el('button', 'btn ghost', '取消')
  ok.addEventListener('click', commit)
  cancel.addEventListener('click', closeSheet)
  row.appendChild(ok)
  row.appendChild(cancel)
  sheet.appendChild(row)
}

function shortUrl (u) {
  try { return new URL(u).hostname.replace(/^www\./, '') } catch { return String(u).slice(0, 30) }
}

// ---------------------------------------------------------------- 图标长按拖拽排序
// 鱼仔 m01715「图标长按上下拖拽排序即可」：按住 400ms 进入拖动，其他图标实时让位，
// 松手一次性 sb.reorder 提交。短按（<400ms 或移动超过 7px）仍然当点击处理。

const HOLD_MS = 400
let hold = null
let sortDrag = null
let suppressClick = false

$('rail').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return
  const b = e.target.closest('.rbtn.site')
  if (!b || !b.dataset.id) return
  hold = { id: b.dataset.id, el: b, x0: e.clientX, y0: e.clientY, timer: 0 }
  hold.timer = setTimeout(() => beginSort(hold), HOLD_MS)
})

function cancelHold () {
  if (!hold) return
  clearTimeout(hold.timer)
  hold = null
}

function beginSort (h) {
  cancelHold()
  if (!h || !h.el || !h.el.isConnected) return
  sortDrag = { id: h.id, el: h.el, y0: h.y0, dy: 0 }
  suppressClick = true
  document.body.classList.add('sorting')
  h.el.classList.add('lift')
}

function moveSort (clientY) {
  const d = sortDrag
  if (!d) return
  d.dy = clientY - d.y0
  d.el.style.transform = 'translateY(' + d.dy + 'px) scale(1.06)'
  // 光标压到哪个图标上，就把它和被拖的那个换位（本地先换，松手再一次性提交）
  const others = [...document.querySelectorAll('#rail .rbtn.site')].filter((n) => n.dataset.id !== d.id)
  const over = others.find((n) => {
    const r = n.getBoundingClientRect()
    return clientY >= r.top && clientY <= r.bottom
  })
  if (!over) return
  const from = S.sites.findIndex((s) => s.id === d.id)
  const to = S.sites.findIndex((s) => s.id === over.dataset.id)
  if (from < 0 || to < 0 || from === to) return
  const [m] = S.sites.splice(from, 1)
  S.sites.splice(to, 0, m)
  renderRail()
  // renderRail 重建了 DOM，被拖的那个元素要重新拿到并保持抬起状态
  const el2 = document.querySelector('#rail .rbtn.site[data-id="' + d.id + '"]')
  if (el2) {
    d.el = el2
    el2.classList.add('lift')
    el2.style.transform = 'translateY(' + d.dy + 'px) scale(1.06)'
  }
}

function endSort () {
  const d = sortDrag
  sortDrag = null
  document.body.classList.remove('sorting')
  if (d && d.el) { d.el.classList.remove('lift'); d.el.style.transform = '' }
  const ids = S.sites.map((s) => s.id)
  sb.reorder(ids).then((st) => { if (st) { S = { ...S, ...st }; render() } })
  setTimeout(() => { suppressClick = false }, 80)
}

window.addEventListener('pointermove', (e) => {
  if (hold && !sortDrag) {
    if (Math.abs(e.clientY - hold.y0) > 7 || Math.abs(e.clientX - hold.x0) > 7) cancelHold()
    return
  }
  if (sortDrag) moveSort(e.clientY)
})
window.addEventListener('pointerup', () => {
  cancelHold()
  if (sortDrag) endSort()
})
window.addEventListener('pointercancel', () => { cancelHold(); if (sortDrag) endSort() })

// ---------------------------------------------------------------- 启动

// 主题存在主壳的 localStorage 里（fxk.accent / fxk.mode）。侧栏壳与主壳同 origin 同 session，
// 直接读同一份即可 —— 不用再走主进程转发一遍。
function readTheme () {
  try {
    return {
      accent: localStorage.getItem('fxk.accent') || 'blue',
      mode: localStorage.getItem('fxk.mode') === 'dark' ? 'dark' : 'light',
    }
  } catch { return { accent: 'blue', mode: 'light' } }
}

async function boot () {
  const ea = $('btnEmptyAdd')
  if (ea) ea.addEventListener('click', () => openSheet('add'))
  S.theme = readTheme()
  applyTheme(S.theme)
  try {
    const st = await sb.get()
    if (st) S = { ...S, ...st, theme: readTheme() }
  } catch (e) { console.error('[sidebar] get failed', e) }
  render()
  sb.onState((st) => { if (st) { S = { ...S, ...st }; render() } })
  // 真实图标是页面加载后才有的，单独增量更新（不整块重绘，免得正在输入的表单被打断）
  sb.onFavicon((d) => {
    if (!d || !d.id) return
    const s = S.sites.find((x) => x.id === d.id)
    if (!s || s.favicon === d.favicon) return
    s.favicon = d.favicon
    renderRail()
  })
  // 播放状态：只更新图标右下角的小点，不整块重绘
  sb.onPlaying((d) => {
    if (!d || !d.id) return
    if (!!playing[d.id] === !!d.playing) return
    playing[d.id] = !!d.playing
    renderRail()
  })
  // 原生右键菜单里的「重命名…」由主进程发过来（0.5.47 起也兼容只传 mode 字符串的老写法）
  sb.onOpenSheet((p) => {
    if (!p) return
    // 主进程统一入口（t38）：弹层打开时点网页区 / 顶栏 / 页签栏，由主进程判定并回发 close，
    // 渲染层只负责把 DOM 收掉 —— 「该不该关」的判断不在这边重复一遍。
    if (typeof p === 'object' && p.close) { closeSheet(); return }
    if (typeof p === 'string') { openSheet(p); return }
    openSheet(p.mode, p.id)
  })
  // 点弹层外面（透明遮罩）关闭
  $('scrim').addEventListener('click', closeSheet)

  sb.onSite((d) => {
    if (!d) return
    site = { ...site, ...d }
    renderPanel()
  })
  // 主壳换主题时侧栏跟着换：storage 事件在 file:// 下不一定跨 webContents 派发，加一层轻轮询兜底
  window.addEventListener('storage', (e) => {
    if (e && e.key && e.key !== 'fxk.accent' && e.key !== 'fxk.mode') return
    S.theme = readTheme(); applyTheme(S.theme)
  })
  setInterval(() => {
    const t = readTheme()
    if (t.accent !== S.theme.accent || t.mode !== S.theme.mode) { S.theme = t; applyTheme(t) }
  }, 1500)

  // 加载失败走 #tipErr（t49 S07）：assertive，且与拖拽气泡 #tip 彻底分开
  sb.onSiteFail((d) => {
    const tip = $('tipErr')
    if (!tip) return
    tip.hidden = false
    tip.textContent = '加载失败：' + (d && d.desc ? d.desc : '网络错误')
    clearTimeout(tipTimer)
    tipTimer = setTimeout(() => { tip.hidden = true }, 2600)
  })
}

boot()
