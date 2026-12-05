/**
 * Edge 早期风格右侧栏 —— 与「一容器一 session」正交的共享浮层。
 *
 * 为什么要单独一个模块：容器的硬约束是「一个容器一份 persist:fxk-<id> 分区」，
 * 而右侧栏里的网站要「所有容器共享登录态」（鱼仔 2026-11-20：每个容器都能刷抖音）。
 * 所以它必须活在固定分区 SHARED_PARTITION 里，绝不借用任何容器的分区，
 * 也不能走 view-host（那里的 normalizePartition 会按容器拼分区名）。
 *
 * 视图结构（同一窗口两块原生视图，叠在页面视图之上）：
 *   shell —— 46px 图标条 + 面板头 + 添加/管理站点的表单，透明背景。
 *            横向铺「stage 右侧留白(46px) + 展开时的面板区」，所以它的右边缘正好压住图标条。
 *   site  —— 当前侧栏网站的页面，铺在面板头下方，后加所以盖住 shell 的面板区。
 *
 * 为什么「浮层」而不是「挤压」：鱼仔明确要求侧栏页面浮于网页之上、不重排网页。
 * 网页视图的 bounds 全程不动，展开/收起只改这两块视图的 bounds，所以不会有白屏或 resize 抖动。
 *
 * 层级：页面视图永远在最底。每次 view-host 新建视图后都会回调 raise() 把这两块重新置顶
 * （contentView.addChildView 对已存在的子视图是「移动到最后」= 置顶）。
 */
import { ipcMain, WebContentsView, BrowserWindow, app, webContents, screen, Menu, dialog } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
// 视图叠放顺序的唯一真源（审计 A11）：侧栏这两块视图不再自己算顺序，只向它登记
import * as viewHost from './view-host.js'
// 内核 UA / Google 登录页「Firefox 身份」的唯一实现（见 container/ua.js 顶部说明）。
// 侧栏站点页与主窗口内嵌标签页共用这一套，不另写一份。
import { configureSession } from './container/ua.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SHELL_HTML = path.join(__dirname, '../renderer/sidebar.html')
const SHELL_PRELOAD = path.join(__dirname, '../preload/sidebar-preload.cjs')
/** 站点页补丁宿主（accounts.google.com 的 document-start 身份对齐）；壳仍用 SHELL_PRELOAD */
const SITE_FIXES_PRELOAD = path.join(__dirname, '../preload/site-fixes.cjs')

/** 图标条宽度 / 面板头高度 —— 唯一真源在 src/shared/sidebar-const.js，三边共用 */
import { RAIL_W, HEAD_H, GRIP_W, MIN_W, MAX_W, DEF_W } from '../shared/sidebar-const.js'
export { RAIL_W, HEAD_H }

/** 侧栏自己的 webContents（壳 + 站点页）。命中这些不算「点了浮层之外」 */
const ownWcs = new WeakSet()

/**
 * 「窗口刚从后台被唤醒」的时间窗（毫秒）。
 * 为什么要这个数：macOS 上从别的 app 点回本窗口，那一击先激活窗口、再把焦点交给被点的视图，
 * 中间有一小段时间 webContents.getFocusedWebContents() 为 null 或仍指着壳视图。
 * 那不是我「点了侧栏外面」，只是激活窗口的中间态 —— 只有这一小段豁免，过了就回到原来的严格判定。
 */
const FOCUS_WAKE_MS = 350

/** 窗口是不是刚被切回来（350ms 内）。host.lastFocusAt 由 registerWindow 里的 win.on('focus') 打点 */
function justWoke (host) {
  if (!host || !host.lastFocusAt) return false
  return Date.now() - host.lastFocusAt < FOCUS_WAKE_MS
}

/**
 * 指针此刻压在窗口的哪块地方：'site'（当前展开的站点页）/ 'shell'（侧栏壳：图标条 + 面板头 + 表单）/ null（别处）。
 * 为什么还要看指针：切回窗口那一瞬间的焦点判据不可靠（见 justWoke），
 * 而指针位置是唯一不受焦点抖动影响的信号 —— 点在抖音画面上，指针就必然落在站点视图矩形里。
 * 坐标换算：getCursorScreenPoint() 给屏幕坐标，视图 setBounds 用的是窗口内容区坐标，所以减 getContentBounds() 的原点。
 */
function cursorZone (host) {
  if (!host || !host.win || host.win.isDestroyed()) return null
  let pt = null
  try { pt = screen.getCursorScreenPoint() } catch { pt = null }
  if (!pt) return null
  let cb = null
  try { cb = host.win.getContentBounds() } catch { cb = null }
  if (!cb) return null
  const x = pt.x - cb.x
  const y = pt.y - cb.y
  const inside = (r) => !!r && r.width > 0 && r.height > 0 &&
    x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height

  // 站点页先判：它铺在壳的面板区之上，同一块像素属于站点，不属于壳
  const active = hostActiveSite(host)
  if (active) {
    const rec = host.sites.get(active.id)
    if (rec && rec.wc && !rec.wc.isDestroyed()) {
      let b = null
      try { b = rec.view.getBounds() } catch { b = null }
      if (inside(b)) return 'site'
    }
  }
  let sb = null
  try { sb = host.view.getBounds() } catch { sb = null }
  if (inside(sb)) return 'shell'
  return null
}

/** 把焦点交给当前展开的站点页（切回窗口时点抖音画面，焦点落在抖音上才滚得动） */
function focusActiveSite (host) {
  if (!host || !host.win || host.win.isDestroyed()) return false
  const active = hostActiveSite(host)
  if (!active) return false
  const rec = host.sites.get(active.id)
  if (!rec || !rec.wc || rec.wc.isDestroyed()) return false
  try { host.win.focus() } catch {}
  try { rec.wc.focus() } catch {}
  return true
}

/**
 * 焦点跑到侧栏之外就收起。
 * 为什么用焦点而不是鼠标事件：页签本体是原生 WebContentsView，它的鼠标事件在渲染进程里被吃掉，
 * 主进程拿不到全局点击（Electron 的 before-input-event 只覆盖键盘）。而焦点变化是主进程可见的：
 * 展开时把焦点给壳，之后点网页/顶栏/别的窗口，壳或站点页必定 blur。
 */
function checkOutside (host) {
  if (!host) return
  // 侧栏内的弹层（添加网站 / 重命名）与「面板开合」是两件事，必须各关各的（t38）。
  // 焦点跑出侧栏壳 = 用户点了网页 / 顶栏 / 页签栏，弹层也得跟着收 ——
  // 否则会留下一个既点不到东西、也不挡任何东西的浮层，直到下次展开侧栏才消失。
  if (host.sheet) closeSheet(host.win, 'blur')
  if (!isHostOpen(host)) return
  setImmediate(() => {
    if (!isHostOpen(host)) return
    const w = host.win
    if (!w || w.isDestroyed()) return
    // ① 指针还压在侧栏壳或站点页矩形里：这一击打的是侧栏自己，不是「浮层之外」。
    //    打的是站点页 → 顺手把焦点交给它，否则从别的窗口切回来点抖音画面，画面滚不动。
    const zone = cursorZone(host)
    if (zone) {
      if (zone === 'site') focusActiveSite(host)
      return
    }
    // ② 窗口刚被唤醒，或侧栏刚刚点开（400ms 内）：这一小段里的 blur、或 getFocusedWebContents() 为 null，
    //    都是切换焦点/加载站点的中间态，不是用户点了侧栏外面 —— 收起来会让侧栏刚点开就瞬间消失。
    if (justWoke(host)) return
    if (host.openedAt && Date.now() - host.openedAt < 400) return
    // 整个窗口失焦（点到了别的 app、别的窗口）：这不是「点了浮层之外」，收起会非常烦人
    let winFocused = true
    try { winFocused = w.isFocused() } catch {}
    if (!winFocused) return
    let focused = null
    try { focused = webContents.getFocusedWebContents() } catch {}
    if (focused) {
      const id = focused.id
      if (host.wc && !host.wc.isDestroyed() && id === host.wc.id) return
      for (const rec of host.sites.values()) {
        if (rec.wc && !rec.wc.isDestroyed() && id === rec.wc.id) return
      }
    } else if (!focused && host.lastFocusAt && Date.now() - host.lastFocusAt < 1000) {
      // 焦点读不到 + 窗口是不久前才回来的：宁可放过这一次，也不能把展开的侧栏误收
      return
    }
    // 焦点落在侧栏以外（网页、外壳渲染层、或整个窗口失焦）→ 收起
    try { toggle(w, false) } catch {}
  })
}

/**
 * 收起时把正在播的媒体摁住。
 * 只调 video.pause() 压不住抖音：它有自己的「离屏自动播放」逻辑，pause 完立刻又 play。
 * 所以这里直接把 HTMLMediaElement.prototype.play 换成空实现（幂等，只装一次），
 * 再把现有 video/audio 全部 pause —— 之后无论页面想怎么续播都播不起来。
 */
const PAUSE_JS = `(() => {
  try {
    if (!window.__fxkPlayHooked) {
      window.__fxkOrigPlay = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function () { return Promise.resolve() }
      window.__fxkPlayHooked = true
    }
    let n = 0
    for (const v of document.querySelectorAll('video,audio')) {
      if (!v.paused) {
        // t62：先把音量压到 0 再 pause。pause 会截断解码采样，直接从有声状态停会有「咔」声
        // （src/main/media-control.js 记过同一个坑）。原音量存在元素上，RESUME_JS 原样还原。
        try { if (typeof v.__fxkSbVol !== "number") v.__fxkSbVol = v.volume; v.volume = 0 } catch (e) {}
        try { v.pause(); n++ } catch (e) {}
      }
    }
    return n
  } catch (e) { return -1 }
})()`

/**
 * 恢复：把 play 还回去，并把刚才被摁停的音视频接着放。
 * t62：旧版只遍历 video，侧栏里的电台 / 音乐类站点（纯 audio）切回来就永久无声；
 * 现在 video 与 audio 一起恢复，音量从 PAUSE_JS 存下的 __fxkSbVol 还原。
 * 解静音（setAudioMuted(false)）由主进程在这段脚本真正跑完之后再做，避免「先解静音、后 play」的爆音。
 */
const RESUME_JS = `(() => {
  try {
    if (!window.__fxkPlayHooked) return 0
    window.__fxkPlayHooked = false
    if (window.__fxkOrigPlay) {
      HTMLMediaElement.prototype.play = window.__fxkOrigPlay
      delete window.__fxkOrigPlay
    }
    let n = 0
    for (const v of document.querySelectorAll('video,audio')) {
      if (v.paused) {
        try {
          if (v.play()) { /* play 返回 promise，失败（自动播放策略）不影响其它元素 */ }
        } catch (e) {}
        if (typeof v.__fxkSbVol === "number") { try { v.volume = v.__fxkSbVol; delete v.__fxkSbVol } catch (e) {} }
        n++
      } else if (typeof v.__fxkSbVol === "number") {
        try { v.volume = v.__fxkSbVol; delete v.__fxkSbVol } catch (e) {}
      }
    }
    return n
  } catch (e) { return -1 }
})()`

/**
 * 抖音播放器初始化：网页全屏 / 解除静音 / 最高画质。只注入到右侧侧边栏的抖音站点视图。
 *
 * 与 PAUSE_JS / RESUME_JS 的契约（这是最容易出事的地方）：
 * ① 进来先看 window.__fxkPlayHooked —— 侧栏收起、切走、主窗口不可见时 PAUSE_JS 已经把音量压到 0
 *    再 pause，此刻解静音就是把声音放出来，所以直接返回 'skip:paused'，一个字节都不动。
 * ② 轮询期间每次 tick 也重查同一标记：初始化跑到一半侧栏被收起，立刻停手。
 * ③ window.__fxkDyInit 只在真正开始干活时才写；暂停跳过不写，这样恢复播放后主进程再注入一次仍然有效。
 * ④ 每项一旦成功就置位、成功即放手：用户之后手动退全屏、手动静音、手动换画质，绝不再改回去。
 * ⑤ 认不出画质档位就整段跳过（宁可不动，也不要把画质点乱）。
 */
const DOUYIN_AUTOPLAY_JS = `(() => {
  try {
    if (window.__fxkPlayHooked) return 'skip:paused'
    if (window.__fxkDyInit) return 'skip:done'
    window.__fxkDyInit = true
    const DEADLINE = Date.now() + 15000
    const state = { muted: false, full: false, quality: false }
    let soundTries = 0
    let fullTries = 0
    let ySent = false
    let mSent = false
    const fire = (el, type) => { try { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })) } catch (e) {} }
    const press = (el) => {
      if (!el) return false
      try {
        fire(el, 'mouseover'); fire(el, 'mouseenter'); fire(el, 'pointerdown')
        fire(el, 'mousedown'); fire(el, 'mouseup'); fire(el, 'click')
        return true
      } catch (e) { return false }
    }
    const isTyping = () => {
      const a = document.activeElement
      if (!a) return false
      const tag = String(a.tagName || '').toUpperCase()
      return tag === 'INPUT' || tag === 'TEXTAREA' || !!a.isContentEditable
    }
    const sendKey = (key, code, keyCode) => {
      if (isTyping()) return false
      try {
        const opts = { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true }
        document.dispatchEvent(new KeyboardEvent('keydown', opts))
        document.dispatchEvent(new KeyboardEvent('keyup', opts))
        return true
      } catch (e) { return false }
    }
    // 抖音推荐流会预加载多个隐藏 video，必须挑当前视口里面积最大的可见 video
    const activeVideo = () => {
      const list = Array.prototype.slice.call(document.querySelectorAll('video'))
      if (!list.length) return null
      let best = null
      let bestScore = -1
      const vw = window.innerWidth || 1
      const vh = window.innerHeight || 1
      for (let i = 0; i < list.length; i++) {
        const v = list[i]
        const r = v.getBoundingClientRect ? v.getBoundingClientRect() : null
        if (!r || r.width < 40 || r.height < 40) continue
        const ix = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0))
        const iy = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0))
        const area = ix * iy
        const score = area + (v.paused ? 0 : 1e8)
        if (score > bestScore) { bestScore = score; best = v }
      }
      return best || list[0]
    }
    const isVisibleEl = (el) => {
      if (!el || !el.getBoundingClientRect) return false
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < (window.innerHeight || 9999)
    }

    // 类名按空格分词比对，不用正则：这段脚本要经过「文件模板字符串 → 注入页面」两层转义，
    // \s 这种写法极易在某一层被吃掉，导致判据静默失效（灰态项照样被点）。
    const hasCls = (el, list) => {
      const w = String((el && el.className) || '').split(' ')
      for (let i = 0; i < list.length; i++) if (w.indexOf(list[i]) >= 0) return true
      return false
    }

    // ① 解除静音：同时解除当前可见 video 静音 + 点击播放器取消静音按钮 + 兜底一次 M 键
    const applySound = () => {
      const v = activeVideo()
      if (!v) return false
      const all = Array.prototype.slice.call(document.querySelectorAll('video'))
      for (let i = 0; i < all.length; i++) {
        try {
          if (all[i].muted) all[i].muted = false
          if (!(all[i].volume > 0)) all[i].volume = 0.8
        } catch (e) {}
      }
      try {
        const btns = Array.prototype.slice.call(document.querySelectorAll(
          '.xgplayer-volume [class*="mute"], .xgplayer-volume[data-state="mute"], [data-e2e="video-player-volume"], [aria-label*="取消静音"], [aria-label*="解除静音"]'
        ))
        for (let i = 0; i < btns.length; i++) {
          const btn = btns[i]
          if (!isVisibleEl(btn)) continue
          const cls = String(btn.className || '')
          const st = String(btn.getAttribute('data-state') || '')
          const label = String(btn.getAttribute('aria-label') || '')
          const isMutedBtn = st === 'mute' || label.indexOf('取消静音') >= 0 || label.indexOf('解除静音') >= 0 || (/mute/i.test(cls) && !/unmute/i.test(cls))
          if (isMutedBtn) { press(btn); break }
        }
      } catch (e) {}
      soundTries++
      if (v.muted && !mSent && soundTries >= 2) {
        mSent = true
        sendKey('m', 'KeyM', 77)
      }
      // 至少确认一次 v.muted === false（最多尝试 4 次避免和用户手动静音打架）
      return (!v.muted && v.volume > 0 && soundTries >= 2) || soundTries >= 4
    }

    // ② 网页全屏：支持按钮点击 + 抖音原生 Y 快捷键，按按钮激活态或播放器宽度判定是否已生效
    const fullOn = () => {
      const btn = document.querySelector('.xgplayer-page-full-screen, [data-e2e="video-player-page-fullscreen"], [class*="page-full-screen"]')
      if (btn) {
        if (hasCls(btn, ['is-active', 'active', 'xgplayer-page-full-screen-active'])) return true
        if (btn.getAttribute('aria-pressed') === 'true') return true
      }
      if (document.querySelector('.xgplayer-page-fullscreen, .xgplayer-is-cssfullscreen')) return true
      const v = activeVideo()
      if (v && v.getBoundingClientRect) {
        const r = v.getBoundingClientRect()
        if (r.width >= (window.innerWidth || 0) * 0.92 && r.height >= (window.innerHeight || 0) * 0.85) return true
      }
      return false
    }
    const applyFull = () => {
      if (fullOn()) return true                 // 已经是网页全屏：不再点一次（点了会退出）
      const v = activeVideo()
      if (!v) return false
      fullTries++
      const btns = Array.prototype.slice.call(document.querySelectorAll(
        '.xgplayer-page-full-screen, [data-e2e="video-player-page-fullscreen"], [class*="page-full-screen"], [aria-label*="网页全屏"]'
      ))
      let clicked = false
      for (let i = 0; i < btns.length; i++) {
        if (isVisibleEl(btns[i])) { press(btns[i]); clicked = true; break }
      }
      // 按钮没找到或点完没生效：补发一次抖音原生 Y 快捷键（只发一次，绝不反复切回）
      if ((!clicked || fullTries >= 2) && !ySent) {
        ySent = true
        sendKey('y', 'KeyY', 89)
      }
      return fullOn() || (ySent && fullTries >= 3)
    }

    // ③ 最高画质：4K > 2K > 1080P/超清/蓝光 > 720P/高清 > 480P/标清，跳过灰态与需登录项
    const rank = (txt) => {
      const t = String(txt || '').toUpperCase()
      if (t.indexOf('4K') >= 0) return 50
      if (t.indexOf('2K') >= 0) return 40
      if (t.indexOf('1080') >= 0 || t.indexOf('超清') >= 0 || t.indexOf('蓝光') >= 0) return 30
      if (t.indexOf('720') >= 0 || t.indexOf('高清') >= 0) return 20
      if (t.indexOf('480') >= 0 || t.indexOf('标清') >= 0) return 10
      return 0
    }
    const dead = (el) => {
      if (!el) return true
      if (hasCls(el, ['disabled', 'is-disabled', 'xgplayer-definition-item-disabled'])) return true
      if (el.getAttribute('aria-disabled') === 'true') return true
      return false
    }
    const itemsOf = () => Array.prototype.slice.call(document.querySelectorAll(
      '.xgplayer-definition-item, .xgplayer-clarity-item, .xgplayer-definition-list li, .xgplayer-clarity-list li'
    ))
    const applyQuality = () => {
      const trigger = document.querySelector('.xgplayer-definition, .xgplayer-clarity')
      if (!trigger) return false
      let items = itemsOf()
      if (!items.length) { press(trigger); items = itemsOf() }   // 菜单是 hover 展开的，先点一次再取
      if (!items.length) return false
      const usable = items.filter((el) => !dead(el))
      if (!usable.length) return false
      usable.sort((a, b) => rank(b.textContent) - rank(a.textContent))
      const best = usable[0]
      if (rank(best.textContent) <= 0) return false              // 认不出档位：不动
      if (hasCls(best, ['is-active', 'active', 'selected'])) return true
      press(best)
      return true
    }

    const tick = () => {
      if (window.__fxkPlayHooked) return           // 中途被收起：立刻停手，别把声音放出来
      if (!state.muted) state.muted = applySound()
      if (!state.full) state.full = applyFull()
      if (!state.quality) state.quality = applyQuality()
      if ((state.muted && state.full && state.quality) || Date.now() > DEADLINE) return
      setTimeout(tick, 500)                        // 播放器异步渲染，最多轮询 10 秒
    }
    tick()
    return 'armed'
  } catch (e) { return 'err:' + (e && e.message) }
})()`

/** 是否为抖音页面（只认 douyin.com 及其子域） */
function isDouyinUrl (url) {
  try { return /^https?:\/\/([a-z0-9-]+\.)*douyin\.com(\/|$)/i.test(String(url || '')) } catch { return false }
}

/**
 * 侧栏抖音站点视图的播放器初始化入口。
 * 站点处于暂停态（收起 / 切走 / 主窗口不可见 / 切了页签）时绝不注入：
 * 那一刻 PAUSE_JS 刚把音量压到 0，注入等于当场解静音。恢复播放时 applySiteRunState 会再调一次。
 */
function maybeDouyinAutoplay (rec) {
  if (!rec || !rec.wc || rec.wc.isDestroyed()) return
  if (rec.paused) return
  if (!isDouyinUrl(safeUrl(rec.wc))) return
  runJS(rec.wc, DOUYIN_AUTOPLAY_JS)
}

/**
 * 在站点页里跑一段脚本。返回 Promise（拿不到页面时返回 null）。
 * t62：这里开始返回 promise —— 恢复播放时主进程要等脚本真正跑完再解静音，
 * 否则「解静音」会抢在 play 之前，音频缓冲区一次性放出就是爆音（media-control.js 的教训）。
 */
function runJS (wc, code) {
  if (!wc || wc.isDestroyed()) { console.log('[sb] runJS skip: destroyed'); return null }
  const trace = !!process.env.FXB_SIDEBAR_TRACE
  try {
    return wc.executeJavaScript(code, true)
      .then((r) => { if (trace) console.log('[sb] js ->', r); return r })
      .catch((e) => { console.log('[sb] js err:', e && e.message); return null })
  } catch (e) { console.log('[sb] js throw:', e && e.message); return null }
}

function stopPauseGuard (site) {
  if (site && site.pauseTimer) { clearInterval(site.pauseTimer); site.pauseTimer = null }
}

/**
 * 暂停期间持续守着：页面可能中途导航到新文档（hook 随旧文档消失），
 * 也可能在播放器 ready 之后才尝试 play。每 2 秒补一次，恢复时立刻停掉。
 *
 * t62 的两处修正：
 * ① 守卫的存活条件从「侧栏是否展开」改成「这个站点是否处于暂停态」（site.paused）。
 *    旧写法 `if (state.open) 停守卫` 让「侧栏开着但站点已经切走」根本没人守 —— 这就是鱼仔
 *    报的「打开抖音后切到别的页签，它还在跑」。判定权现在只在 applySiteRunState 手里。
 * ② 守卫只在 paused 为真时存在，恢复时由同一个入口停掉，不存在「忘了停」的分支。
 */
function startPauseGuard (site) {
  if (!site) return
  console.log('[sb] pause guard on, url=' + safeUrl(site.wc))
  if (site.pauseTimer) return
  runJS(site.wc, PAUSE_JS)
  site.pauseTimer = setInterval(() => {
    if (!site.paused) { stopPauseGuard(site); return }
    runJS(site.wc, PAUSE_JS)
  }, 2000)
}

/** 所有容器共享的固定分区：整个功能的核心，绝不能按容器拼 */
export const SHARED_PARTITION = 'persist:fxk-shared'



/** 首次安装的默认站点（鱼仔的常用四件套） */
const DEFAULT_SITES = [
  { id: 'douyin', name: '抖音', url: 'https://www.douyin.com/', color: '#1f1f26', favicon: 'https://www.douyin.com/favicon.ico' },
  { id: 'xhs', name: '小红书', url: 'https://www.xiaohongshu.com/explore', color: '#ff2e4d', favicon: 'https://www.xiaohongshu.com/favicon.ico' },
  { id: 'bili', name: 'B站', url: 'https://www.bilibili.com/', color: '#fb7299', favicon: 'https://www.bilibili.com/favicon.ico' },
  { id: 'weread', name: '微信读书', url: 'https://weread.qq.com/', color: '#2f6ae0', favicon: 'https://weread.qq.com/favicon.ico' },
]

/** 历史版本的默认宽度：存档里是这些值就当用户没手动调过，直接升到当前 DEF_W */
const LEGACY_DEF_W = [300, 320, 360, 400, 460, 520, 640, 720]
/**
 * 面板上下各内缩的像素：给壳里那条 1px 框线让位。
 * 为什么是 2 而不是 1：站点页是原生视图，压在内缩 1px 上面时那条线在 Retina 合成里会被吃掉
 * （鱼仔 0.5.45 复测「上下还是看不见，只有左边框」）。留 2px 后 1px 画线、1px 露出面板底色，
 * 视觉上和左边框一致，且无论合成怎么取整都能看见。
 */
const PANEL_EDGE = 2
/** 弹层打开时壳向左多扩出来的宽度（够放 300px 的小卡片 + 间距） */
const POP_W = 360
/** 站点页 URL 变更统一走这里，带原因打日志，方便查「收起展开就重载」 */
function loadSite (wc, url, why) {
  if (!wc || wc.isDestroyed() || !url) return false
  if (process.env.FXB_SIDEBAR_TRACE) console.log('[sb] loadURL', why, url)
  try { wc.loadURL(url); return true } catch { return false }
}

let storePath = ''
// 2026-11-21：新增 siteWidths —— 每个站点各记一份面板宽度（{ siteId: width }）。
// 以前只有全局 width（所有站点共用一个），抖音要宽、文档要窄的场景没法同时满足。
// 不并进 state.sites 数组里，是因为站点数组是「用户可见的排列」，宽度是「布局偏好」，混在一起以后改结构容易打架。
let state = { open: false, width: DEF_W, siteWidths: {}, activeId: null, sites: [], settings: { keepPlaying: false } }
/**
 * 已经打开的站点 id（有 WebContents 在跑）：图标右下角的「运行中」圆点靠它驱动。
 * 右键「关闭网页」销毁页面后从这里移掉，圆点随之消失（鱼仔 m01838）。
 * 只存内存不落盘：重启客户端后所有站点都算没打开，点图标才创建页面。
 */
const running = new Set()
/**
 * 未读角标（波次2.1-B2）：siteId -> badgeText（'3' / '99+'）。
 * 由站点页 page-title-updated 的标题解析而来（如「(5) 抖音」），只存内存不落盘，
 * 随状态广播下发（state.unread），壳里渲染成图标右上角的红点胶囊。
 */
const unreadMap = new Map()
/** 最近一次打开（展开）过的侧栏站点 id：主进程快捷键 toggleLastSite 的回退目标 */
let lastActiveSiteId = null
/** winId -> { win, view, wc, site, rail, ready, pending } */
const hosts = new Map()
// 注入进来（src/main/index.js 的 init 调用）的外部能力。
// t62 新增两个：activeTabId() 读主窗口当前活动页签，hasTab(id) 判断页签是否还存在。
// 为什么要注入而不是 import：sidebar.js 不能反向依赖 index.js（会成环），
// 而「主窗口切页签」这件事只有主窗口知道 —— 侧栏自己是另一棵树。
let deps = { createTab: null, currentTabUrl: null, activeTabId: null, hasTab: null, theme: null, onOpenSiteInTab: null }

function file () {
  if (!storePath) storePath = path.join(app.getPath('userData'), 'sidebar.json')
  return storePath
}

function clampW (w, win) {
  const n = Math.round(Number(w) || 0)
  if (!n) return DEF_W
  // 恢复允许拖到最宽（右侧图标条 + 左侧留 60px），不再按 74% 锁死上限；
  // 同时保留 push/snap 按当前窗口夹取，确保大屏旧值在较小副屏上仍可从第 1 像素流畅往回拖。
  let lim = MAX_W
  try {
    const cw = win && !win.isDestroyed() ? win.getContentBounds().width : 0
    if (cw) lim = Math.max(MIN_W, Math.min(MAX_W, cw - RAIL_W - 60))
  } catch {}
  return Math.max(MIN_W, Math.min(lim, n))
}

/**
 * 当前面板该有多宽：优先用该站点自己记的宽度，没记过就回落全局 width。
 * 用的时候按当前窗口 win 夹上下限，所以大屏记下的宽值在较小副屏窗口上会自动缩到合理比例。
 */
function widthOf (siteId, win = null) {
  const own = siteId ? Number(state.siteWidths[siteId]) : 0
  return clampW(own > 0 ? own : state.width, win)
}

function clampedWidthsForWin (win) {
  const sw = {}
  for (const [k, v] of Object.entries(state.siteWidths || {})) {
    sw[k] = clampW(v, win)
  }
  return { width: clampW(state.width, win), siteWidths: sw }
}

/**
 * 每站点宽度映射的清洗：只留 { 站点 id: 正整数 }。
 * 这里不夹上下限：窗口大小会变（外接显示器、手动缩放），用的时候再按当前窗口夹（见 widthOf）。
 */
function saneSiteWidths (raw) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  for (const k of Object.keys(raw)) {
    const id = String(k || '')
    const n = Math.round(Number(raw[k]) || 0)
    if (id && n > 0) out[id] = n
  }
  return out
}

function load () {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'))
    if (raw && typeof raw === 'object') {
      state = {
        open: !!raw.open,
        width: clampW(LEGACY_DEF_W.includes(Number(raw.width)) ? DEF_W : raw.width),
        // 旧存档没有这个字段 → 空映射，所有站点回落到上面的全局 width（平滑读入，不用迁移脚本）
        siteWidths: saneSiteWidths(raw.siteWidths),
        activeId: typeof raw.activeId === 'string' ? raw.activeId : null,
        // t49 S05：parseSiteUrl 变严之后，旧存档里「abc 被补成 https://abc」这类站点会归一化成空 url，
        // 必须在这里滤掉 —— 否则侧栏会多出一个点不动的空站点，比原来更糟。
        sites: Array.isArray(raw.sites) ? raw.sites.filter((s) => s && s.url).map(saneSite).filter((s) => s.url) : DEFAULT_SITES.slice(),
        // 旧存档没有 settings 字段，取默认值即可
        settings: { keepPlaying: !!(raw.settings && raw.settings.keepPlaying) },
      }
      if (!state.sites.length) state.sites = DEFAULT_SITES.slice()
      return
    }
  } catch {}
  state = { open: false, width: DEF_W, siteWidths: {}, activeId: null, sites: DEFAULT_SITES.slice(), settings: { keepPlaying: false } }
}

function saneSite (s) {
  return {
    id: String(s.id || crypto.randomBytes(4).toString('hex')),
    name: String(s.name || hostOfUrl(s.url) || '网站').slice(0, 40),
    url: normalizeUrl(s.url),
    color: s.color || '#4a7fc1',
    icon: s.icon || '',
    favicon: typeof s.favicon === 'string' ? s.favicon : '',
  }
}

function hostOfUrl (u) {
  try { return new URL(u).hostname.replace(/^www\./, '') } catch { return '' }
}

/**
 * 解析用户填的网址，失败时给出**能照着改**的原因（t49 S05）。
 *
 * 为什么不能只做「补 https://」：旧实现 normalizeUrl 对任何不含 scheme 的字符串
 * 都补 https:// 了事，于是用户在「添加网站」里填 abc 会得到一个站点
 * https://abc（打不开），填「纯空格」也被 trim 成空后静默返回。用户看到的现象是
 * 「点了添加，列表里多出一个打不开的东西」或者「点了没反应」，完全不知道该改什么。
 *
 * 判据（顺序即优先级）：
 *  ① 空 → 请填写网址；
 *  ② 含空白（中间有空格/Tab）→ 网址里不能有空格；
 *  ③ 已带 scheme 但不是 http/https（javascript: / file: / data: / chrome: …）→ 只支持 http/https；
 *     侧栏站点是会被真正加载的外部网页，放行 file:// 或 javascript: 是安全事故；
 *  ④ 没有 scheme → 补 https:// 再用 URL 解析，解析不了或主机名不像主机 → 不是有效网址；
 *  ⑤ 通过 → 返回 URL.href（会顺手补尾部 / 并做规范化）。
 * localhost / 127.0.0.1 / [::1] 单独放行：本机调试是正常用法。
 */
function parseSiteUrl (u) {
  const s = String(u || '').trim()
  if (!s) return { error: '请填写网址' }
  if (/\s/.test(s)) return { error: '网址里不能有空格' }
  // 「localhost:3000」「dev.local:8080」不是 scheme 而是 host:port —— 冒号后面紧跟纯数字就当端口。
  // 不单独判这一条的话，本机调试最常用的写法会被上面那行当成未知协议拒掉（实测 localhost:3000 报错）。
  const looksScheme = /^[a-z][a-z0-9+.-]*:/i.test(s)
  const looksHostPort = /^[a-z][a-z0-9+.-]*:\d+(?:[/?#]|$)/i.test(s)
  if (looksScheme && !looksHostPort && !/^https?:\/\//i.test(s)) {
    return { error: '只支持 http / https 网址（javascript:、file: 这类地址不允许）' }
  }
  const cand = /^https?:\/\//i.test(s) ? s : 'https://' + s.replace(/^\/+/, '')
  let parsed = null
  try { parsed = new URL(cand) } catch { return { error: '这不是一个有效的网址，例如 https://example.com' } }
  if (!/^https?:$/.test(parsed.protocol)) return { error: '只支持 http / https 网址' }
  const host = parsed.hostname || ''
  const isLocal = host === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')
  // 主机名必须至少是「a.b」形态：单段（abc）当域名是打不开的，宁可当场拒绝
  const looksHost = isLocal || /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host)
  if (!looksHost) return { error: '这不是一个有效的网址，例如 https://example.com' }
  return { url: parsed.href }
}

/** 读盘归一化用：非法的一律丢成空串（由调用方决定丢弃还是报错） */
function normalizeUrl (u) {
  return parseSiteUrl(u).url || ''
}

let saveTimer = 0
function save () {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = 0
    try { fs.writeFileSync(file(), JSON.stringify(state, null, 2)) } catch (e) { console.warn('[sidebar] save failed', e?.message) }
  }, 200)
}

function theme () {
  try {
    const t = deps.theme && deps.theme()
    if (t && (t.accent || t.mode)) return { accent: t.accent || 'blue', mode: t.mode || 'light' }
  } catch {}
  return { accent: 'blue', mode: 'light' }
}

function isHostOpen (host) {
  return host ? !!host.open : !!state.open
}

function hostActiveId (host) {
  return (host && host.activeId) || state.activeId
}

function hostActiveSite (host) {
  const aid = hostActiveId(host)
  return state.sites.find((s) => s.id === aid) || null
}

/** 推给某个窗口的壳视图（按该窗口自身尺寸夹过 width / siteWidths，避免大屏旧值在副屏拖不动） */
function push (host) {
  if (!host || host.wc.isDestroyed()) return
  const { width, siteWidths } = clampedWidthsForWin(host.win)
  const payload = { ...state, width, siteWidths, open: isHostOpen(host), activeId: hostActiveId(host), theme: theme(), running: [...running], unread: Object.fromEntries(unreadMap) }
  if (host.ready) {
    try { host.wc.send('fxk:sb:state', payload) } catch {}
  } else {
    host.pending = payload
  }
}

function broadcast () {
  for (const host of hosts.values()) push(host)
}

export function syncTheme () {
  broadcast()
}

function snap (host = null) {
  const { width, siteWidths } = clampedWidthsForWin(host?.win || null)
  return { ...state, width, siteWidths, open: isHostOpen(host), activeId: hostActiveId(host), theme: theme(), running: [...running], unread: Object.fromEntries(unreadMap) }
}

function activeSite () {
  return state.sites.find((s) => s.id === state.activeId) || null
}

// ---------------------------------------------------------------- 让位租约

function yieldsOf (host) {
  if (!host.yields) host.yields = new Map()
  return host.yields
}

/** 两个矩形是否相交（任意一侧没给矩形 = 不知道 = 保守当作相交） */
function rectsOverlap (a, b) {
  if (!a || !b) return true
  return !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y)
}

/**
 * 这块矩形现在是否被某个浮层租约压住。
 * rect 传 null = 「这个视图整体是否需要让位」这种粗判断（raise 用）。
 */
function isYielded (host, rect) {
  const m = yieldsOf(host)
  if (!m.size) return false
  for (const r of m.values()) {
    if (!r) return true          // 全窗让位（右键菜单 / 全屏模态）
    if (rectsOverlap(r, rect)) return true
  }
  return false
}

// ---------------------------------------------------------------- 视图

function raise (win) {
  const host = hostOf(win)
  if (!host) return false
  // 有让位租约在时，绝不要把壳/站点视图 reorder 到浮层上面：浮层是叠加的原生视图，
  // 我们一 addChildView 就把它盖住了。注意这里只跳过「置顶」，不影响布局 ——
  // 布局与显隐由 layoutHost 负责，它不再因为让位而早退（那是 A02 卡死的根因）。
  if (isYielded(host, null)) return false
  const w = host.win
  if (!w || w.isDestroyed()) return false
  // 顺序交给 view-host 的 LAYER_ORDER 整体重放（审计 A11 / R7）。
  // 以前这里是「先 addChildView(壳) 再 addChildView(当前站点)」，浮层宿主与
  // view-host.reattachView() 各有一套同样逻辑，谁最后动谁在上面成了隐式契约。
  // 现在侧栏只登记两层视图（sidebarShell=壳、sidebarSite=当前站点），摆位由一处负责。
  return viewHost.applyViewOrder(w)
}

/** 向 view-host 登记侧栏这两层视图（只登记一次；provider 按窗口查 host，天然支持独立窗口） */
let sidebarLayersOn = false
function registerSidebarLayers () {
  if (sidebarLayersOn) return
  sidebarLayersOn = true
  viewHost.registerLayer('sidebarShell', (w) => {
    const h = hostOf(w)
    return h && h.view ? h.view : null
  })
  viewHost.registerLayer('sidebarSite', (w) => {
    const h = hostOf(w)
    if (!h || !isHostOpen(h)) return null
    const active = hostActiveSite(h)
    const s = active ? h.sites.get(active.id) : null
    return s && s.view ? s.view : null
  })
}

/** 页面视图挂载后把侧栏重新提到最上层（view-host 的 afterAttach 钩子会调） */
export function raiseFor (win) {
  return raise(win)
}

function hostOf (win) {
  if (!win || !win.id) return null
  const h = hosts.get(win.id)
  if (h && h.win && !h.win.isDestroyed()) return h
  return null
}

/**
 * 侧栏快捷键全量接入：给侧栏壳（host.wc）与每个侧栏站点页（rec.wc）挂上完整应用快捷键，
 * 既支持 Option+S / Option+1..9 展开与收起，也支持 Cmd+T / Cmd+K / Cmd+L / Cmd+, / Cmd+R 等
 * 全部其他快捷键，避免聚焦进入侧栏后其他快捷键全部失效。
 */
const COLLAPSE_BEFORE_SHELL_KEYS = new Set([
  'new-tab', 'reopen-tab', 'new-container', 'open-settings',
  'palette', 'history-panel', 'downloads-panel', 'favorites-panel',
  'focus-omni', 'omni-suggest',
])

function hookSidebarShortcuts (wc, win, isSitePage = false) {
  if (!wc || wc.isDestroyed()) return
  if (typeof deps.hookAppKeys === 'function') {
    try {
      deps.hookAppKeys(wc, (name) => {
        if (isSitePage && name === 'reload-page') {
          try { if (!wc.isDestroyed()) wc.reload() } catch {}
          return
        }
        if (COLLAPSE_BEFORE_SHELL_KEYS.has(name)) {
          try { toggle(win, false, { restoreFocus: false }) } catch {}
        }
        try { deps.sendAppKey?.(name, win) } catch {}
      }, win)
      return
    } catch {}
  }
  // 兜底：未注入 deps.hookAppKeys 时至少保证 Option+S / Option+1..9 可开合
  try {
    wc.on('before-input-event', (ev, input) => {
      if (!input || input.type !== 'keyDown') return
      if (!input.alt || input.control || input.meta) return
      const ak = String(input.key || '').toLowerCase()
      const ac = String(input.code || '')
      if (ac === 'KeyS' || ak === 's' || ak === 'ß') {
        try { ev.preventDefault() } catch {}
        toggleLastSite(win)
        return
      }
      const m = /^(?:Digit|Numpad)([1-9])$/.exec(ac) || /^([1-9])$/.exec(ak)
      if (m && m[1]) {
        try { ev.preventDefault() } catch {}
        toggleSiteByIndex(win, Number(m[1]) - 1)
      }
    })
  } catch {}
}

/** 把焦点可靠交给侧栏当前站点页（视图可见并摆完位置之后调用，滚动/输入与快捷键立刻生效） */
function focusSidebarSite (host, rec) {
  if (!host || !rec || !rec.wc || rec.wc.isDestroyed()) return
  try { if (host.win && !host.win.isDestroyed() && host.win.isFocused()) host.win.focus() } catch {}
  try { rec.wc.focus() } catch {}
}

export function registerWindow (win) {
  if (!win || win.isDestroyed()) return null
  const exist = hostOf(win)
  if (exist) return exist

  const view = new WebContentsView({
    webPreferences: {
      preload: SHELL_PRELOAD,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      backgroundThrottling: false,
    },
  })
  try { view.setBackgroundColor('#00000000') } catch {}
  try { win.contentView.addChildView(view) } catch (e) { console.warn('[sidebar] addChildView failed', e?.message) }
  try { view.setBounds({ x: 0, y: 0, width: 0, height: 0 }) } catch {}
  try { view.setVisible(false) } catch {}

  const host = {
    win, view, wc: view.webContents, sites: new Map(), rail: null, ready: false, pending: null,
    // 每个窗口独立维护自己的侧栏展开态与当前站点，避免在独立窗口打开侧栏时主窗口跟着弹一个空白框
    open: hosts.size === 0 ? !!state.open : false,
    activeId: state.activeId,
    // 窗口级焦点时间戳：用来分辨「用户点了侧栏外面」和「窗口刚从后台被点回来」（见 justWoke）。
    // 切去别的 app 时 lastBlurAt 记一笔，点回来时 lastFocusAt 记一笔，两者都只读不落盘。
    lastBlurAt: 0, lastFocusAt: 0,
    // 浮层让位租约：reason -> 矩形（null = 全窗让位）。用 Map 而不是布尔，
    // 这样「查找栏让位」和「设置面板让位」互不覆盖，谁关谁释放，不会互相误恢复（R10）。
    yields: new Map(),
  }
  hosts.set(win.id, host)
  ownWcs.add(host.wc)
  hookSidebarShortcuts(host.wc, win)
  registerSidebarLayers()
  // 壳失焦 = 用户点到了面板以外（网页、顶栏、或别的窗口）
  try { host.wc.on('blur', () => checkOutside(host)) } catch {}

  // 窗口级焦点：只打时间戳，不动布局。checkOutside / collapseIfOpen / 图标点击都靠它判断
  // 「这一下是切回窗口」还是「用户在已聚焦的窗口里点了外面」。
  try { win.on('blur', () => { host.lastBlurAt = Date.now() }) } catch (e) { console.warn('[sidebar] win blur hook failed', e?.message) }
  try { win.on('focus', () => { host.lastFocusAt = Date.now() }) } catch (e) { console.warn('[sidebar] win focus hook failed', e?.message) }

  host.wc.on('did-finish-load', () => {
    host.ready = true
    console.log('[sidebar] shell ready win=' + (win && win.id) + ' html=' + SHELL_HTML)
    if (host.pending) { const p = host.pending; host.pending = null; try { host.wc.send('fxk:sb:state', p) } catch {} }
    layoutHost(host)
  })
  host.wc.on('render-process-gone', () => { host.ready = false; host.pending = null })
  try { host.wc.setWindowOpenHandler(() => ({ action: 'deny' })) } catch {}
  try {
    host.wc.on('will-navigate', (e, url) => { if (!/^file:/.test(String(url || ''))) e.preventDefault() })
  } catch {}

  try { host.wc.loadFile(SHELL_HTML) } catch (e) { console.warn('[sidebar] loadFile failed', e?.message) }

  // t62：窗口最小化 / 隐藏 / 回来都要重算站点运行状态（hidden 这个原因）。
  // 挂在这里而不是壳里：窗口级事件只有主进程收得到。
  for (const ev of ['minimize', 'restore', 'hide', 'show']) {
    try { win.on(ev, () => { try { syncRunStates(win) } catch (e) { console.warn('[sidebar] syncRunStates failed', e && e.message) } }) } catch (e) {}
  }

  win.once('closed', () => destroyWindow(win))
  return host
}

/**
 * 判断某个 webContentsId 是否属于「主窗口右侧栏里的站点网页视图」。
 * 只认 host.sites 里的站点页：侧栏壳（host.wc）与独立窗口一律返回 false。
 * index.js 用它把「Google 登录页使用 Firefox 身份」的判据从主窗口标签页扩展到侧栏站点。
 */
export function isSidebarSiteWc (wcId) {
  if (!wcId) return false
  for (const host of hosts.values()) {
    if (!host || !host.win || host.win.isDestroyed()) continue
    for (const rec of host.sites.values()) {
      try {
        if (rec.wc && !rec.wc.isDestroyed() && rec.wc.id === wcId) return true
      } catch {}
    }
  }
  return false
}

function ensureSite (host, id) {
  const sid = id || state.activeId
  if (!sid) return null
  const exist = host.sites.get(sid)
  if (exist && exist.view && !exist.view.webContents.isDestroyed()) return exist
  const site = state.sites.find((s) => s.id === sid)
  if (!site) return null

  // 共享分区同样要挂内核基础 UA 与 Google 登录页身份钩子（与主窗口内嵌标签页同一套）。
  // 必须在第一个站点视图建出来之前配好，否则首批请求会带着 Electron 默认 UA 出去。
  try { configureSession(SHARED_PARTITION) } catch (e) { console.warn('[sidebar] configureSession failed', e && e.message) }

  const view = new WebContentsView({
    webPreferences: {
      // 关键：固定共享分区，所有容器共用这一份 cookie / localStorage
      partition: SHARED_PARTITION,
      // 站点补丁宿主：accounts.google.com 在 document-start 阶段把 navigator 对齐成 Firefox，
      // 其它域名不注入任何脚本。壳仍是 SHELL_PRELOAD，两者互不影响。
      preload: SITE_FIXES_PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  })
  // 0.5.47（鱼仔 m01715）：收起侧栏不再静音 —— 声音交给「后台续播」开关管

  // 一个站点一个 WebContents。t62 起「切走」也会暂停 —— 旧注释写的「切走只是隐藏、页面继续跑」
  // 正是鱼仔报的那个 Bug 的根源，已推翻：运行状态由 applySiteRunState 按原因集合统一管。
  // reasons 是「谁要求暂停」的集合（不是布尔），paused 只是它的派生值，方便机读与幂等比较。
  const rec = { id: sid, view, wc: view.webContents, reasons: new Set(), paused: false, pauseTimer: null, throttled: false }
  host.sites.set(sid, rec)
  running.add(sid)
  ownWcs.add(rec.wc)
  hookSidebarShortcuts(rec.wc, host.win, true)
  // 首次加载完成时若侧栏仍停在该站点（刚刚展开），把焦点递进站点页，方便直接滚动或打字
  try {
    rec.wc.on('dom-ready', () => {
      if (isHostOpen(host) && hostActiveId(host) === sid && host.openedAt && Date.now() - host.openedAt < 4000) {
        focusSidebarSite(host, rec)
      }
    })
  } catch {}
  // 从侧栏网页里点出去，也算点了浮层之外
  try { rec.wc.on('blur', () => checkOutside(host)) } catch {}
  try {
    rec.wc.on('destroyed', () => {
      stopPauseGuard(rec)
      if (host.sites.get(sid) === rec) host.sites.delete(sid)
      running.delete(sid)
    })
  } catch {}

  const isShown = () => hostActiveId(host) === sid
  const notify = () => {
    if (!isShown() || host.wc.isDestroyed()) return
    try {
      host.wc.send('fxk:sb:site', {
        url: safeUrl(rec.wc),
        title: safeTitle(rec.wc),
        loading: rec.wc.isLoading(),
        canBack: rec.wc.navigationHistory?.canGoBack?.() ?? false,
      })
    } catch {}
  }
  // 真实站点图标：页面加载时把它报的 icon URL 记到站点条目，壳里直接当 <img src> 用
  rec.wc.on('page-favicon-updated', (_e, icons) => {
    const iconUrl = Array.isArray(icons) ? icons.find((u) => /^https?:/i.test(String(u))) : ''
    if (!iconUrl) return
    try {
      // 站点页可能已经被导航到别的域，别把图标记到错的条目上
      if (new URL(safeUrl(rec.wc)).hostname !== new URL(site.url).hostname) return
    } catch { return }
    if (site.favicon === iconUrl) return
    site.favicon = iconUrl
    save()
    for (const h of hosts.values()) {
      try { if (h.ready && !h.wc.isDestroyed()) h.wc.send('fxk:sb:favicon', { id: sid, favicon: iconUrl }) } catch {}
    }
  })
  // 播放状态：图标条右下角的小播放点靠它驱动（收起后仍然播放时也要能看到在播）
  const announcePlaying = (playing) => {
    for (const h of hosts.values()) {
      try { if (h.ready && !h.wc.isDestroyed()) h.wc.send('fxk:sb:playing', { id: sid, playing: !!playing }) } catch {}
    }
  }
  try { rec.wc.on('media-started-playing', () => announcePlaying(true)) } catch {}
  try { rec.wc.on('media-paused', () => announcePlaying(false)) } catch {}

  for (const ev of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page', 'page-title-updated']) {
    try { rec.wc.on(ev, notify) } catch {}
  }
  // 未读角标（波次2.1-B2）：标题开头的括号数字（「(12) 抖音」「[3+] 消息」）就是站点自己报的未读数。
  // 数字 > 0 记进 unreadMap（>99 封顶 '99+'），归零/消失就删掉，然后广播给侧栏壳画红点。
  // 抖音 SPA 常驻长连接、标题反复重写，这里必须幂等：值没变时不重发（broadcast 内部按窗口 push 也会判 ready）。
  try {
    rec.wc.on('page-title-updated', (_e, title) => {
      const m = /^\s*[\(\[（【]\s*(\d+\+?)\s*[\)\]）】]/.exec(String(title || ''))
      const num = m ? parseInt(m[1], 10) : 0
      const text = num > 0 ? (num > 99 ? '99+' : String(num)) : null
      if (text) {
        if (unreadMap.get(sid) === text) return
        unreadMap.set(sid, text)
      } else {
        if (!unreadMap.has(sid)) return
        unreadMap.delete(sid)
      }
      broadcast()
    })
  } catch {}
  rec.wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (isMain === false) return
    notify()
    try { host.wc.send('fxk:sb:site-fail', { code, desc, url }) } catch {}
  })
  // t62 ⑧：导航到新文档后旧文档的 play hook 一起消失，新文档的播放器是全新的。
  // 这个站点此刻如果处于暂停态，必须在新文档里重新装一遍，否则从侧栏点一个链接过去就开始播。
  try {
    rec.wc.on('did-finish-load', () => { if (rec.paused) runJS(rec.wc, PAUSE_JS) })
  } catch (e) { console.warn('[sidebar] hook did-finish-load failed', e && e.message) }

  // 抖音播放器初始化（网页全屏 / 解除静音 / 最高画质），只对这个站点的抖音页面生效。
  // 三个事件都挂：dom-ready 抢在播放器渲染前装好，did-finish-load 兜首屏，
  // did-navigate-in-page 兜抖音 SPA 内部切页（脚本自带 __fxkDyInit 幂等标记，重复注入立刻返回）。
  // 其它站点不进这个分支（maybeDouyinAutoplay 里先判 URL），侧栏壳与独立窗口完全不受影响。
  for (const ev of ['dom-ready', 'did-finish-load', 'did-navigate-in-page']) {
    try {
      rec.wc.on(ev, () => maybeDouyinAutoplay(rec))
    } catch (e) { console.warn('[sidebar] hook ' + ev + ' failed', e && e.message) }
  }

  // 侧栏里的链接新窗口请求：留在侧栏里加载（够用，也不至于把主窗口的页签搞乱）
  try {
    rec.wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) loadSite(rec.wc, url, 'window-open')
      return { action: 'deny' }
    })
  } catch {}

  try { host.win.contentView.addChildView(view) } catch (e) { console.warn('[sidebar] site addChildView failed', e?.message) }
  try { view.setBounds({ x: 0, y: 0, width: 0, height: 0 }) } catch {}
  try { view.setVisible(false) } catch {}
  return rec
}

function safeUrl (wc) {
  try { return wc.isDestroyed() ? '' : wc.getURL() } catch { return '' }
}
function safeTitle (wc) {
  try { return wc.isDestroyed() ? '' : wc.getTitle() } catch { return '' }
}

/** 壳上报的 rail 矩形（相对窗口内容区，和页面视图同一套坐标） */
export function setBounds (win, rect) {
  const host = hostOf(win)
  if (!host) return false
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return false
  host.rail = {
    x: Math.round(rect.x || 0),
    y: Math.round(rect.y || 0),
    width: Math.round(rect.width) || RAIL_W,
    height: Math.round(rect.height),
  }
  layoutHost(host)
  return true
}

/**
 * 浮层（设置面板 / 命令面板 / 查找栏等）打开时让位：浮层是全窗口的，侧栏如果把视图提到最上层会盖住它。
 * 浮层关掉后再调一次 suppress(win, false) 恢复。
 */
export function acquireYield (win, reason, rect) {
  const host = hostOf(win)
  if (!host) return false
  const key = String(reason || 'yield')
  yieldsOf(host).set(key, rect
    ? { x: Math.round(rect.x || 0), y: Math.round(rect.y || 0), width: Math.round(rect.width || 0), height: Math.round(rect.height || 0) }
    : null)
  layoutHost(host)
  return true
}

export function releaseYield (win, reason) {
  const host = hostOf(win)
  if (!host) return false
  yieldsOf(host).delete(String(reason || 'yield'))
  layoutHost(host)
  return true
}

/** 按前缀批量释放（浮层关掉时不知道具体 token 的兜底路径） */
export function releaseYields (win, prefix) {
  const host = hostOf(win)
  if (!host) return false
  const p = prefix ? String(prefix) : ''
  const m = yieldsOf(host)
  for (const k of [...m.keys()]) { if (!p || k.startsWith(p)) m.delete(k) }
  layoutHost(host)
  return true
}

export function hasYield (win) {
  const host = hostOf(win)
  return !!host && yieldsOf(host).size > 0
}

/** 某个具体租约在不在（续租前判断用：不能让 update 这条高频路径凭空建租约） */
export function hasYieldOf (win, reason) {
  const host = hostOf(win)
  if (!host) return false
  return yieldsOf(host).has(String(reason || 'yield'))
}

/**
 * 兼容旧调用点的薄封装（语义已从「全局布尔」换成租约，见 R10）。
 * 现在只声明一个全窗租约；具体哪个浮层盖住哪块由 acquireYield 的 rect 决定。
 */
export function suppress (win, on) {
  return on ? acquireYield(win, 'legacy:suppress', null) : releaseYield(win, 'legacy:suppress')
}

/** 拖拽调宽开始/结束：拖拽期间壳视图铺满窗口，保证 mousemove 不丢 */
export function setDragging (win, on) {
  const host = hostOf(win)
  if (!host) return false
  host.dragging = !!on
  layoutHost(host)
  return true
}

// ---------------------------------------------------------------- 站点运行状态（t62）

/**
 * 侧栏站点的暂停 / 恢复只有一个入口：applySiteRunState(rec, reasons)。
 *
 * 为什么是「原因集合」而不是一个布尔（R10、t62 硬点②）：
 * 有四个来源会要求暂停，解除时机各不相同 ——
 *   collapsed  侧栏整体收起（⌘B / 拖窄）。keepPlaying 只豁免这一个来源，其它一律不豁免。
 *   switched   在侧栏里切到别的站点（等切回来才恢复）。
 *   hidden     主窗口最小化 / 隐藏（窗口回来就恢复）。
 *   main-tab   主窗口切到别的页签（切回原来那个页签才恢复）。
 *
 * **「让位」不算暂停来源**（队长 m07137 口径）：浮层压住侧栏、壳里开着弹层、面板临时不可见，
 * 都只是「用户在看别的面板」，不是「用户离开了这个站点」。若把让位也算成暂停，就会出现
 *「一点面板，侧栏里的视频就停」，这是缺陷。让位只影响绘制（setVisible）与节流（setBackgroundThrottling），
 * 媒体与计时器照旧 —— 弹层一关视图立刻回来，音频一直没断。
 * 用一个布尔的话，后到的「不需要暂停」会把前一个来源的要求抹掉 ——
 * 表现就是「弹层关掉后本该恢复的站点没恢复」「收起再展开时把所有站点都杀了（包括后台在听的那个）」。
 * 集合里只要还有任何一个原因就保持暂停，集合清空才恢复。
 */

function sameReasonSet (a, b) {
  if (!a || !b || a.size !== b.size) return false
  for (const x of a) if (!b.has(x)) return false
  return true
}

/** 主窗口当前活动页签（由 index.js 注入；没注入 = 不知道 = 不产生 main-tab 这个原因） */
function activeTabId () {
  try { return String((deps.activeTabId && deps.activeTabId()) || '') } catch (e) { return '' }
}

function tabStillExists (id) {
  if (!id) return false
  try { return deps.hasTab ? !!deps.hasTab(id) : true } catch (e) { return true }
}

/**
 * 侧栏展开期间「锁住」的那个主窗口页签。
 * 语义：侧栏展开时切主窗口页签 = 用户已经离开这组侧栏内容的上下文 → 站点暂停；切回来就恢复。
 * 侧栏收起时锁跟着主窗口走（下次展开时重新锁）。
 * 锁指向的页签被关掉时必须重新锁，否则站点会永久停在一个再也回不来的页签上 ——
 * 这是「布尔覆盖」之外另一种常见死锁，所以这里每次都比一次 hasTab。
 */
function tabContextOf (host) {
  const cur = activeTabId()
  if (!cur) return ''
  if (!isHostOpen(host)) { host.tabContext = cur; return cur }
  if (!host.tabContext || !tabStillExists(host.tabContext)) host.tabContext = cur
  return host.tabContext
}

/** 这个站点当前该暂停吗（返回原因集合，空集合 = 该正常跑） */
function siteReasons (rec, ctx) {
  const out = new Set()
  // ① 侧栏整体收起：keepPlaying 唯一豁免范围（用户正在后台听的那个站点要能继续）
  const hostOpen = ctx.open !== undefined ? !!ctx.open : !!state.open
  if (!hostOpen && !(state.settings && state.settings.keepPlaying)) out.add('collapsed')
  // ② 侧栏里切到了别的站点
  if (!ctx.active || ctx.active.id !== rec.id) out.add('switched')
  // ③ 主窗口不可见
  if (ctx.hidden) out.add('hidden')
  // ④ 主窗口切去了别的页签（侧栏此刻锁的是另一个页签）
  if (ctx.mainTab && ctx.tabContext && ctx.mainTab !== ctx.tabContext) out.add('main-tab')
  return out
}

/**
 * 站点运行状态的唯一入口（R10 / t62）。幂等：每帧都调也不会抖（先比集合再比 paused）。
 * 暂停顺序：先 setAudioMuted(true) 掐掉输出流，再进页面 pause —— pause 截断采样也听不见。
 * 恢复顺序：先进页面 play，等脚本真正跑完再 setAudioMuted(false) —— 反过来会爆音。
 */
function applySiteRunState (rec, reasons) {
  if (!rec || !rec.wc || rec.wc.isDestroyed()) return
  const next = new Set(reasons || [])
  const paused = next.size > 0
  if (rec.paused === paused && sameReasonSet(rec.reasons, next)) return
  rec.reasons = next
  rec.paused = paused
  if (paused) {
    try { rec.wc.setAudioMuted(true) } catch (e) { console.warn('[sidebar] mute failed', e && e.message) }
    startPauseGuard(rec)
  } else {
    stopPauseGuard(rec)
    const p = runJS(rec.wc, RESUME_JS)
    const afterResume = () => {
      try { if (!rec.wc.isDestroyed()) rec.wc.setAudioMuted(false) } catch (e) { console.warn('[sidebar] unmute failed', e && e.message) }
      // 恢复播放之后再补一次抖音初始化：暂停期间注入被挡掉了（那会儿解静音就是爆音），
      // 现在声音已经回来，全屏 / 静音 / 画质可以正常应用（脚本自身幂等，已应用过就空转）。
      maybeDouyinAutoplay(rec)
    }
    if (p && typeof p.then === 'function') p.then(afterResume, afterResume)
    else afterResume()
  }
}

/**
 * 外部（主窗口状态广播 / 窗口最小化恢复 / 顶层开关变化）通知「该重算了」。
 * 直接调 layoutHost，不复制一份原因计算：布局与运行状态必须用同一份
 * active / showSite / yield 判定，复制一份迟早漂（t62 之前两者就已经漂过一次）。
 * layoutHost 全程幂等。返回处理了几个窗口，方便排查。
 */
export function syncRunStates (win) {
  let n = 0
  for (const host of hosts.values()) {
    if (win && host.win !== win) continue
    if (!host.rail) continue          // 还没量过图标条：没有矩形可算，等下一次 layoutHost
    layoutHost(host)
    n++
  }
  return n
}

function layoutHost (host) {
  // 注意：这里**不**因为「有浮层让位」而提前 return。原来的 `if (host.suppressed) return`
  // 是 A02 的根因 —— 让位一开，布局就再也不跑了；而恢复又挂在一个可能永远不成立的条件上
  // （浮层关掉时才调 suppress(false)），侧栏于是一直藏到重启。
  // 现在：布局永远算到底，用「这个视图是否被浮层矩形压住」决定 setVisible，恢复是必然发生的。
  if (!host || !host.rail) return
  if (process.env.FXB_SIDEBAR_TRACE) console.log('[sidebar] layout', host.win && host.win.id, JSON.stringify(host.rail), 'open=' + isHostOpen(host), 'w=' + widthOf(hostActiveId(host)))
  const w = host.win
  if (!w || w.isDestroyed()) return
  const r = host.rail
  const open = isHostOpen(host)
  const curActiveId = hostActiveId(host)
  // 按当前窗口宽度自适应夹取（主副屏尺寸不同也能正常留白、随时可拖拽调宽）
  const panelW = open ? widthOf(curActiveId, w) : 0

  // shell 铺满「rail + 面板 + 左侧 4px 外置拖拽热区」；收起时只剩 rail
  const gripPad = panelW > 0 ? 4 : 0
  const shellW = Math.max(panelW + gripPad, host.sheet ? POP_W : 0)
  const shellRect = host.dragging
    ? { x: 0, y: r.y, width: r.x + r.width, height: r.height }
    : { x: r.x - shellW, y: r.y, width: r.width + shellW, height: r.height }
  try { host.view.setBounds(shellRect) } catch {}
  const shellYielded = isYielded(host, shellRect)
  try { host.view.setVisible(!shellYielded) } catch {}

  const active = hostActiveSite(host)
  const showSite = open && !host.sheet && panelW > 0 && r.height > HEAD_H + 20
  // 上下左右严格统一 2px 内缩，底边与主画布 4px 间距齐平，完全锁在 #panel 9px 圆角边框内
  const EDGE = 2
  const BOTTOM_GAP = 4
  const sbRect = {
    x: r.x - panelW + EDGE,
    y: r.y + EDGE,
    width: Math.max(10, panelW - EDGE * 2),
    height: Math.max(10, r.height - BOTTOM_GAP - EDGE * 2),
  }
  const siteYielded = isYielded(host, sbRect)
  for (const [sid, rec] of host.sites) {
    const visible = showSite && !!active && sid === active.id && !siteYielded
    try { if (typeof rec.view.setBorderRadius === 'function') rec.view.setBorderRadius(7) } catch {}
    try { rec.view.setBounds(sbRect) } catch {}
    try { rec.view.setVisible(visible) } catch {}
    // t62 ⑤：不可见时打开「后台节流」。WebContentsView.setVisible(false) 只是不合成、不绘制，
    // 页面照样满速跑 rAF / setInterval / 解码 —— 这是「切走了还在跑」的另一半（另一半是没暂停媒体）。
    // 打开后 Chromium 把不可见页面的定时器压到约 1 秒一次；可见时立刻还给 false（双向，不是一次性开关）。
    if (rec.throttled !== !visible) {
      rec.throttled = !visible
      try { rec.wc.setBackgroundThrottling(!visible) } catch (e) { console.warn('[sidebar] throttle failed', e && e.message) }
    }
  }

  // 站点运行状态（t62）：暂停 / 恢复只有 applySiteRunState 一个入口，原因集合由 siteReasons 算出。
  // 四个暂停来源用集合叠加、互不覆盖：收起 / 切站点 / 窗口不可见 / 主窗口切页签。
  // 让位（浮层压住、壳里开弹层）不在其中：它只影响下面那次 setVisible 与节流。
  const runCtx = {
    open,
    active,
    // 这里**故意没有 offscreen / yielded**：让位（浮层压住、壳里开着弹层、面板临时不可见）不等于用户离开，
    // 队长 m07137 明确「一点面板视频就停」算缺陷。让位只走上面的 setVisible / setBackgroundThrottling：
    // 画面收走、计时器放慢，但音频与 currentTime 继续 —— 弹层关掉视图立刻回来。
    hidden: !w.isVisible() || w.isMinimized(),
    mainTab: activeTabId(),
    tabContext: tabContextOf(host),
  }
  for (const rec of host.sites.values()) applySiteRunState(rec, siteReasons(rec, runCtx))

  if (process.env.FXB_SIDEBAR_TRACE && showSite) console.log('[sb] site bounds', JSON.stringify(sbRect), 'active=' + (active && active.id))
  // 弹层开着时，这一拍里出现的页面视图（切容器 / 新页签 / 从独立窗口搬回）也要一起被接管，
  // 否则点它不会关弹层 —— 守卫按 webContents 幂等挂，反复调用没有副作用。
  guardOutsideInputs(host)
  raise(w)
}

// ---------------------------------------------------------------- 侧栏内弹层的跨视图点外关闭（t38）

/**
 * 侧栏里的弹层（添加网站 / 重命名）画在侧栏壳自己的 DOM 里，网页是另一块原生 WebContentsView，
 * 顶栏与页签栏又在主窗口壳的渲染进程里 —— 三块 webContents 之间没有事件冒泡，
 * 弹层永远收不到「用户点了网页 / 顶栏 / 页签栏」这种通知，于是一直挂着（t34 的唯一遗留）。
 *
 * 拆成两件事，各用唯一能胜任的机制：
 *
 * ① 「该关了」由主进程判定：webContents 的 'input-event' 是主进程唯一能看到这三块 webContents
 *    鼠标动作的入口，收到 mouseDown 就把弹层收掉（观察型，不需要取消事件）。
 *
 * ② 「这一次点击不能落到目标上」不能靠 ①：实测（Electron 44.7.0，隔离实例 /tmp/fxb-t38）
 *    在 input-event 里 event.preventDefault() 之后，页面照样收到 mousedown 与 click
 *    （测试页 __downs / __clicks 各 +1）—— 鼠标事件的通知发生在转发之后，取消不了。
 *    改成在目标自己身上装一层「吞事件」的壳，弹层一关立刻撤掉：
 *      ● 网页区：对可见页面视图 executeJavaScript 注入 window capture 监听，
 *        只做 stopPropagation + preventDefault —— 不碰页面 DOM、不碰页面状态、不碰样式；
 *      ● 壳（顶栏 / 页签栏 / 页签）：注入一个全窗透明遮罩 div，壳里那些按钮点不到。
 *    两条注入都带幂等标记，关闭时调对应卸载函数；页面导航会重建 window，所以还要在
 *    did-finish-load 后按需重装，窗口里不留残留。
 *
 * 为什么不新建一块透明 WebContentsView 盖住网页区：view-host 的 LAYER_ORDER 不在本单范围内，
 * 而原生浮层宿主已随 v1 壳层下线，重新引入第二套层序的代价大于收益。
 */
const SHELL_COVER_ID = 'fxkSheetOutsideGuard'

/** 页面侧：装 / 卸「吞掉这一次点击」的 capture 监听（只存在于弹层打开期间） */
const PAGE_SWALLOW_ON = [
  '(function () {',
  '  try {',
  '    if (window.__fxkSheetSwallow) return "already"',
  '    var TYPES = ["mousedown", "mouseup", "click", "auxclick", "contextmenu", "dblclick"]',
  '    var stop = function (e) {',
  '      try { e.stopImmediatePropagation(); e.preventDefault() } catch (err) {}',
  '      // 一次手势的最后一个事件是 mouseup；click / auxclick / contextmenu 紧跟其后合成，',
  '      // 所以推到下一个任务再解除，保证这一次点击连 click 都到不了页面本体。',
  '      if (e && e.type === "mouseup") setTimeout(off, 0)',
  '    }',
  '    for (var i = 0; i < TYPES.length; i++) window.addEventListener(TYPES[i], stop, true)',
  '    var off = function () {',
  '      try { for (var i = 0; i < TYPES.length; i++) window.removeEventListener(TYPES[i], stop, true) } catch (err) {}',
  '      try { window.removeEventListener("blur", off, true) } catch (err) {}',
  '      try { delete window.__fxkSheetSwallow } catch (err) { window.__fxkSheetSwallow = null }',
  '      return "removed"',
  '    }',
  '    window.addEventListener("blur", off, true)',
  '    window.__fxkSheetSwallow = off',
  '    return "installed"',
  '  } catch (e) { return "error:" + (e && e.message) }',
  '})()',
].join('\n')
const PAGE_SWALLOW_OFF = '(function () { try { return window.__fxkSheetSwallow ? window.__fxkSheetSwallow() : "none" } catch (e) { return "error:" + (e && e.message) } })()'

/** 壳侧：全窗透明遮罩（层级用层变量 --z-modal，不写魔法数字） */
const SHELL_COVER_ON = [
  '(function () {',
  '  try {',
  '    if (document.getElementById("' + SHELL_COVER_ID + '")) return "already"',
  '    var d = document.createElement("div")',
  '    d.id = "' + SHELL_COVER_ID + '"',
  '    d.setAttribute("data-fxk-sheet-guard", "1")',
  '    d.style.cssText = "position:fixed;left:0;top:0;right:0;bottom:0;background:transparent;cursor:default;z-index:calc(var(--z-modal) + 10)"',
  '    var stop = function (e) { try { e.stopPropagation(); e.preventDefault() } catch (err) {} }',
  '    var TYPES = ["mousedown", "mouseup", "click", "auxclick", "dblclick", "contextmenu"]',
  '    for (var i = 0; i < TYPES.length; i++) d.addEventListener(TYPES[i], stop, true)',
  '    ;(document.body || document.documentElement).appendChild(d)',
  '    return "installed"',
  '  } catch (e) { return "error:" + (e && e.message) }',
  '})()',
].join('\n')
const SHELL_COVER_OFF = '(function () { try { var d = document.getElementById("' + SHELL_COVER_ID + '"); if (d && d.parentNode) d.parentNode.removeChild(d); return d ? "removed" : "none" } catch (e) { return "error:" + (e && e.message) } })()'

const inputGuarded = new WeakSet()
const pageSwallowArmed = new WeakSet()

/** 观察鼠标：只判「按下」，命中就把弹层收掉（弹层一关，注入的壳由 releaseOutsideGuards 撤掉） */
function guardInput (win, wc) {
  if (!win || win.isDestroyed() || !wc || wc.isDestroyed()) return false
  if (inputGuarded.has(wc)) return false
  inputGuarded.add(wc)
  try {
    wc.on('input-event', (event, input) => {
      const type = input && input.type
      if (type !== 'mouseDown') return
      const host = hostOf(win)
      if (!host || !host.sheet) {
        // 上一轮手势没等到 mouseup（例如按着拖到窗口外松手）会留下监听：下一次按下先清干净，
        // 保证「弹层没开的时候点页面」一定是真点，不会被上一个手势的残留吞掉。
        if (pageSwallowArmed.has(wc)) { pageSwallowArmed.delete(wc); disarmPageSwallow(wc) }
        return
      }
      closeSheet(win, wc === win.webContents ? 'shell-click' : 'page-click')
    })
  } catch (e) {
    console.warn('[sidebar] input guard failed', e && e.message)
    return false
  }
  return true
}

/** 给一块页面 webContents 装上吞点击的壳（幂等；导航后重装一次） */
function armPageSwallow (win, wc) {
  if (!win || win.isDestroyed() || !wc || wc.isDestroyed()) return false
  if (pageSwallowArmed.has(wc)) return false
  pageSwallowArmed.add(wc)
  try {
    wc.on('did-finish-load', () => {
      pageSwallowArmed.delete(wc)
      const host = hostOf(win)
      if (host && host.sheet) armPageSwallow(win, wc)
    })
  } catch {}
  try { wc.executeJavaScript(PAGE_SWALLOW_ON, true).catch(() => {}) } catch {}
  return true
}

function disarmPageSwallow (wc) {
  if (!wc || wc.isDestroyed()) return
  try { wc.executeJavaScript(PAGE_SWALLOW_OFF, true).catch(() => {}) } catch {}
}

/** 弹层打开期间，把这个窗口可能被点到的 webContents 全接管（幂等，可以在每次布局里调用） */
function guardOutsideInputs (host) {
  if (!host || !host.sheet) return 0
  const win = host.win
  if (!win || win.isDestroyed()) return 0
  let n = 0
  // 顶栏 / 页签栏 / 页签：落在主窗口壳上（网页区被原生视图盖着，事件不会到壳）
  if (guardInput(win, win.webContents)) n++
  if (!host.shellCovered) { host.shellCovered = true; try { win.webContents.executeJavaScript(SHELL_COVER_ON, true).catch(() => {}) } catch {} }
  // 网页区：本窗口的页面视图（独立窗口里的页面不归这个窗口管）
  let list = []
  try { list = viewHost.list() || [] } catch { list = [] }
  for (const entry of list) {
    if (!entry || !entry.wc || entry.wc.isDestroyed()) continue
    if (entry.hostWin && entry.hostWin !== win) continue
    if (!entry.visible) continue
    if (guardInput(win, entry.wc)) n++
    if (armPageSwallow(win, entry.wc)) n++
  }
  // 侧栏壳自己不挂：弹层就在它里面，点它就是点弹层（内部遮罩 #scrim 由渲染层处理）
  return n
}

/**
 * 撤掉弹层期间装的两层壳（页面注入 + 壳遮罩）；观察者留着，它们自己判 host.sheet。
 * opts.keepPageSwallow：手势型关闭时用 —— 见 closeSheet 里的说明。
 */
function releaseOutsideGuards (host, opts = {}) {
  if (!host) return 0
  const win = host.win
  let n = 0
  if (host.shellCovered) {
    host.shellCovered = false
    if (win && !win.isDestroyed()) {
      try { win.webContents.executeJavaScript(SHELL_COVER_OFF, true).catch(() => {}) ; n++ } catch {}
    }
  }
  let list = []
  try { list = viewHost.list() || [] } catch { list = [] }
  for (const entry of list) {
    if (!entry || !entry.wc || entry.wc.isDestroyed()) continue
    if (win && entry.hostWin && entry.hostWin !== win) continue
    if (!pageSwallowArmed.has(entry.wc)) continue
    pageSwallowArmed.delete(entry.wc)
    // keepPageSwallow 时只摘标记、不卸载：这一次鼠标还按着，卸载会让随后的 mouseup / click 漏到页面本体上。
    // 页面里的监听会在这次手势的 mouseup 之后自撤（PAGE_SWALLOW_ON 里 setTimeout(off, 0)）；
    // 摘标记是为了下一轮打开弹层时重新注入（注入脚本本身幂等，重装不会叠加）。
    if (!opts.keepPageSwallow) disarmPageSwallow(entry.wc)
    n++
  }
  return n
}

/** 侧栏内弹层当前是否打开（给 index.js / 探针用） */
export function isSheetOpen (win) {
  const host = hostOf(win)
  return !!(host && host.sheet)
}

/**
 * 关闭侧栏内弹层的唯一入口（主进程侧）。
 * 三个外部入口（点网页区 / 点顶栏页签栏 / 焦点跑出侧栏）都走它，保证三件事同时发生：
 *   ① host.sheet 归 false  ② 视图重排（站点页回来）  ③ 通知侧栏壳把 DOM 收掉。
 * 顺序不能颠倒：先 layoutHost 再发消息，站点视图一回来就不会出现「弹层还画着、站点页已经盖上来」的一帧。
 */
export function closeSheet (win, reason) {
  const host = hostOf(win)
  if (!host || !host.sheet) return false
  host.sheet = false
  // 手势型关闭（点了网页区 / 顶栏页签栏）不能立刻卸载页面的吞点击监听：这一次鼠标还按着，
  // 紧接着的 mouseup 与 click 会落到页面本体上，必须让监听等手势结束自撤。
  // 其它关闭方式（Esc / 点内部按钮 / 点 scrim / 收起侧栏）没有外部手势在进行，立即撤干净。
  // 只有「点在网页区」这一种需要保留页面里的监听：那一次手势的 mouseup / click 会落在网页上。
  // 点顶栏 / 页签栏时手势在壳里，页面没有收到任何事件，注入可以直接摘干净。
  const byGesture = reason === 'page-click'
  releaseOutsideGuards(host, { keepPageSwallow: byGesture })
  layoutHost(host)
  try {
    if (host.wc && !host.wc.isDestroyed()) host.wc.send('fxk:sb:open-sheet', { close: true, reason: reason || '' })
  } catch (e) { console.warn('[sidebar] closeSheet notify failed', e && e.message) }
  return true
}

/** 展开时确保当前站点的页面已经加载 */
function ensureSiteLoaded (host) {
  const site = hostActiveSite(host)
  if (!site) return
  const rec = ensureSite(host, site.id)
  if (!rec) return
  const cur = safeUrl(rec.wc)
  if (!cur || cur === 'about:blank') loadSite(rec.wc, site.url, 'ensureSiteLoaded')
}

// ---------------------------------------------------------------- 状态变更

function setState (patch, win) {
  const target = win ? hostOf(win) : null
  let changed = false
  let widthChanged = false
  if (patch && typeof patch.open === 'boolean') {
    if (target) {
      if (patch.open !== !!target.open) { target.open = patch.open; changed = true }
    } else if (patch.open !== state.open) {
      state.open = patch.open
      for (const h of hosts.values()) h.open = patch.open
      changed = true
    }
  }
  if (patch && patch.width != null) {
    const w = clampW(patch.width, win)
    if (w !== state.width) { state.width = w; changed = true; widthChanged = true }
  }
  if (patch && typeof patch.activeId === 'string') {
    if (target) {
      if (patch.activeId !== target.activeId) { target.activeId = patch.activeId; changed = true }
    } else if (patch.activeId !== state.activeId) {
      state.activeId = patch.activeId
      for (const h of hosts.values()) h.activeId = patch.activeId
      changed = true
    }
  }
  if (changed) {
    save()
    const affected = (target && !widthChanged) ? [target] : [...hosts.values()]
    for (const h of affected) {
      if (isHostOpen(h) && patch && (patch.open === true || patch.activeId)) ensureSiteLoaded(h)
      layoutHost(h)
      push(h)
      // 展开时把焦点交给壳：之后点面板以外，壳会 blur，外部点击才收得起来
      if (isHostOpen(h) && patch && patch.open === true) {
        try { if (!h.wc.isDestroyed()) h.wc.focus() } catch {}
      }
    }
  } else {
    const affected = target ? [target] : [...hosts.values()]
    for (const h of affected) layoutHost(h)
  }
  return changed
}

function activate (id, win) {
  const site = state.sites.find((s) => s.id === id)
  if (!site) return false
  // 波次2.1-B2：记住最近一次展开的站点，供主进程快捷键 toggleLastSite 回退使用
  lastActiveSiteId = id
  const host = hostOf(win)
  const opening = !isHostOpen(host) || hostActiveId(host) !== id
  if (host) {
    host.activeId = id
    host.open = true
    host.openedAt = Date.now()
  } else {
    state.activeId = id
    state.open = true
  }
  save()
  if (host) {
    const rec = ensureSite(host, id)
    if (rec) {
      // 只有这个站点是第一次打开（about:blank）才加载地址。
      // 从 A 切到 B 再切回 A：A 的页面一直在跑，回来看还是原来那一页。
      const cur = safeUrl(rec.wc)
      if (!cur || cur === 'about:blank') loadSite(rec.wc, site.url, 'activate/first')
      layoutHost(host)
      push(host)
      // 先 layoutHost 让 rec.view 设为可见且有真实 bounds，再把焦点直接交进站点页（而非停在窄壳上）
      focusSidebarSite(host, rec)
      setTimeout(() => {
        if (isHostOpen(host) && hostActiveId(host) === id) focusSidebarSite(host, rec)
      }, 60)
      try { host.wc.send('fxk:sb:site', { url: safeUrl(rec.wc), title: safeTitle(rec.wc), loading: rec.wc.isLoading() }) } catch {}
    }
  } else {
    broadcast()
  }
  return opening
}

/**
 * 关闭网页 —— 把该站点的页面彻底销毁：后台不再跑、图标右下角的运行圆点消失。
 * 鱼仔 m01838「只有右键退出后，该页面才彻底关闭且不显示状态小圆点」。
 * 再点图标等于重新打开（会重新创建 WebContents 并回到首页）。
 */
function closeSite (id, win) {
  const site = state.sites.find((s) => s.id === id)
  if (!site) return false
  // 正在看这个站就先收起，别让人对着空白面板
  for (const h of hosts.values()) {
    try { if (h.open && hostActiveId(h) === id) toggle(h.win, false) } catch {}
  }
  for (const h of hosts.values()) {
    const rec = h.sites.get(id)
    if (!rec) continue
    h.sites.delete(id)
    stopPauseGuard(rec)
    try { h.win?.contentView.removeChildView(rec.view) } catch {}
    try { if (!rec.wc.isDestroyed()) rec.wc.close() } catch {}
  }
  running.delete(id)
  broadcast()
  for (const h of hosts.values()) layoutHost(h)
  return true
}

/** 兼容老 IPC：hibernate 就是关闭网页，wake 就是重新打开 */
function hibernateSite (id, win) { return closeSite(id, win) }
function wakeSite (id, win) { return activate(id, win) }

function destroySiteViews (id) {
  for (const h of hosts.values()) {
    const rec = h.sites.get(id)
    if (!rec) continue
    h.sites.delete(id)
    stopPauseGuard(rec)
    try { h.win?.contentView.removeChildView(rec.view) } catch {}
    try { if (!rec.wc.isDestroyed()) rec.wc.close() } catch {}
  }
  running.delete(id)
}

function removeSite (id) {
  destroySiteViews(id)
  // 未读角标跟着站点一起清，否则删掉的站点会在图标条上留下永远消化不掉的红点
  unreadMap.delete(id)
  if (lastActiveSiteId === id) lastActiveSiteId = state.sites.find((s) => s.id !== id)?.id || null
  state.sites = state.sites.filter((s) => s.id !== id)
  // 站点删了，它那份宽度记录也一起清掉：留着不只是垃圾数据，以后同 id 重建会被旧宽度扣住
  try { if (state.siteWidths) delete state.siteWidths[id] } catch {}
  if (state.activeId === id) state.activeId = state.sites[0]?.id || null
  if (!state.sites.length) {
    state.open = false
    for (const h of hosts.values()) h.open = false
  }
  save()
  for (const h of hosts.values()) layoutHost(h)
  broadcast()
}

export function collapseIfOpen (win, opts = {}) {
  const host = win ? hostOf(win) : null
  if (host && host.sheet) {
    try { closeSheet(host.win, 'outside') } catch {}
  }
  if (!isHostOpen(host)) return false
  // 刚通过快捷键或点击展开的 450ms 内，addChildView / applyViewOrder 可能触发底层网页的瞬时 focus 回弹，
  // 这不是用户点回主网页 —— 忽略该回弹并把焦点稳固交回侧栏站点页；真实 mousedown 则立即收起。
  if (opts.fromFocus && host && host.openedAt && Date.now() - host.openedAt < 450) {
    const active = hostActiveSite(host)
    const rec = active ? host.sites.get(active.id) : null
    if (rec) focusSidebarSite(host, rec)
    return false
  }
  // 主壳的 onMouseDownCapture 只要窗内一按下就会发 collapse，可它分不清两种情况：
  //   ① 这一下是「点回窗口」的第一击（窗口刚被唤醒，指针在抖音画面上）；
  //   ② 指针其实落在侧栏壳/站点页矩形里（壳里 mousedown 的冒泡路径）。
  // 两种都不是「用户点了侧栏外面」，一律放过 —— 否则从别的窗口切回来一碰侧栏就没了。
  if (host && (cursorZone(host) || justWoke(host))) return false
  try { toggle(win || (hosts.values().next().value && hosts.values().next().value.win), false) } catch {}
  return true
}

export function toggle (win, on, opts = {}) {
  const host = hostOf(win)
  const curOpen = isHostOpen(host)
  const want = typeof on === 'boolean' ? on : !curOpen
  // 点「当前已展开站点的图标」本来等于收起侧栏，但若这一下是在唤醒失焦窗口，
  // 它表达的是「我要回到抖音」而不是「收起侧栏」：保持展开，把焦点交给站点页。
  // 只在窗口刚被点回来的 350ms 内成立；窗口原本就聚焦时照旧收起（鱼仔指定的场景 2 / 场景 3）。
  if (!want && opts.fromRailIcon && host && justWoke(host)) {
    try { if (!host.win.isDestroyed()) host.win.focus() } catch {}
    focusActiveSite(host)
    push(host)
    return curOpen
  }
  if (host) {
    host.open = want
  } else {
    state.open = want
    for (const h of hosts.values()) h.open = want
  }
  save()
  if (host) {
    if (host.open) {
      host.openedAt = Date.now()
      ensureSiteLoaded(host)
    } else {
      host.openedAt = 0
    }
    layoutHost(host)
    push(host)
    if (host.open) {
      const active = hostActiveSite(host)
      const rec = active ? host.sites.get(active.id) : null
      if (rec) {
        focusSidebarSite(host, rec)
        setTimeout(() => {
          if (isHostOpen(host) && hostActiveId(host) === active.id) focusSidebarSite(host, rec)
        }, 60)
      } else {
        try { if (!host.wc.isDestroyed()) host.wc.focus() } catch {}
      }
    } else if (opts.restoreFocus !== false) {
      try { deps.focusMainContent?.(host.win) } catch {}
      setTimeout(() => {
        if (!isHostOpen(host)) {
          try { deps.focusMainContent?.(host.win) } catch {}
        }
      }, 50)
    }
    return host.open
  }
  for (const h of hosts.values()) layoutHost(h)
  broadcast()
  return state.open
}

// ---------------------------------------------------------------- 快捷键入口（波次2.1-B2）

/**
 * 快捷键「展开/收起最近一次的侧栏站点」：
 * 已展开 → 收起；已收起 → 展开 lastActiveSiteId（没记录过就取第一个站点）。
 * 供主进程快捷键（如 Option+` 等，注册在 index.js，不在本文件）调用。
 */
export function toggleLastSite (win) {
  const host = hostOf(win)
  if (isHostOpen(host)) { toggle(win, false); return true }
  const id = lastActiveSiteId && state.sites.some((s) => s.id === lastActiveSiteId)
    ? lastActiveSiteId
    : (state.sites[0]?.id || null)
  if (!id) return false
  activate(id, win)
  return true
}

/**
 * 快捷键「按 0-based 索引切站点」（Option+1..9）：
 * 取 state.sites[idx]；已是当前展开站点 → 收起；否则展开它。
 */
export function toggleSiteByIndex (win, idx) {
  const i = Math.round(Number(idx))
  const site = state.sites[i]
  if (!site) return false
  const host = hostOf(win)
  if (isHostOpen(host) && hostActiveId(host) === site.id) { toggle(win, false); return true }
  activate(site.id, win)
  return true
}

// ---------------------------------------------------------------- IPC

let ipcReady = false
export function init (options = {}) {
  if (options) deps = { ...deps, ...options }
  load()
  if (!state.open && !state.activeId) state.activeId = state.sites[0]?.id || null
  if (ipcReady) return
  ipcReady = true

  const winOf = (e) => { try { return BrowserWindow.fromWebContents(e.sender) } catch { return null } }

  // 主壳上报 rail 矩形（每次 resize / 布局变化都会来）
  ipcMain.on('fxk:sidebar:bounds', (e, rect) => {
    const win = winOf(e)
    if (!win) return
    const host = hostOf(win) || registerWindow(win)
    if (host) setBounds(win, rect)
  })

  // 壳视图读状态
  ipcMain.handle('fxk:sb:get', (e) => {
    const win = winOf(e)
    const host = hostOf(win) || (win ? registerWindow(win) : null)
    // 面板收起时不去偷偷创建页面（否则一启动图标上就亮「运行中」）；展开/点图标时才建
    const aid = hostActiveId(host)
    if (host && isHostOpen(host) && aid && !host.sites.has(aid)) ensureSiteLoaded(host)
    return { ...snap(host), tabUrl: currentTabUrl() }
  })

  ipcMain.handle('fxk:sb:set', (e, patch) => {
    const win = winOf(e)
    setState(patch || {}, win)
    return snap(hostOf(win))
  })

  ipcMain.handle('fxk:sb:activate', (e, { id }) => {
    const win = winOf(e)
    activate(id, win)
    return snap(hostOf(win))
  })

  // source='rail-icon' 表示这一下点的是图标条上的站点按钮（渲染层只在这种点击上报），
  // toggle 用它区分「收起指令」与「切回窗口时要回来」——见 toggle 里的 justWoke 分支
  ipcMain.handle('fxk:sb:toggle', (e, { open, source } = {}) => {
    const win = winOf(e)
    toggle(win, open, { fromRailIcon: source === 'rail-icon' })
    return snap(hostOf(win))
  })
  ipcMain.on('fxk:sidebar:collapse', (e) => { collapseIfOpen(winOf(e)) })

  // 壳里弹出表单 / 收起表单：站点页要让位，不然表单被原生视图盖死
  ipcMain.on('fxk:sb:sheet', (e, on) => {
    const host = hostOf(winOf(e))
    if (!host) return
    const want = !!on
    // 幂等：渲染层每次 syncOverlay 都会报一次，状态没变就不必重排、更不必重装守卫
    if (host.sheet === want) {
      if (want) guardOutsideInputs(host)
      return
    }
    host.sheet = want
    // 弹层一打开就把「外部点击」接管下来；关闭时撤掉注入的吞点击壳（观察者留着，自己判 host.sheet）
    if (want) { layoutHost(host); guardOutsideInputs(host) } else { releaseOutsideGuards(host); layoutHost(host) }
  })

  // 拖拽调宽：siteId 有值 → 记到该站点名下；没有 → 改全局默认宽度（旧渲染层/老入口调用仍然可用）。
  // 落盘走 save() 的 200ms 防抖，所以拖动过程中每帧调用也不会每帧写盘。
  ipcMain.on('fxk:sb:resize', (e, { width, siteId } = {}) => {
    const win = winOf(e)
    const w = clampW(width, win)
    const id = siteId ? String(siteId) : ''
    const known = id && state.sites.some((s) => s.id === id)
    if (known) {
      if (Number(state.siteWidths[id]) === w) return
      state.siteWidths[id] = w
    } else {
      if (w === state.width) return
      state.width = w
    }
    save()
    for (const h of hosts.values()) layoutHost(h)
  })

  ipcMain.handle('fxk:sb:add', (e, payload = {}) => {
    // t49 S05：错误文案必须能指导用户怎么改，不能一律「网址不合法」
    const parsed = parseSiteUrl(payload.url)
    if (parsed.error) return { ok: false, error: parsed.error }
    const url = parsed.url
    const name = String(payload.name || '').trim() || hostOfUrl(url)
    const site = saneSite({ name, url, icon: payload.icon || '', color: payload.color || '' })
    site.id = crypto.randomBytes(5).toString('hex')
    state.sites.push(site)
    const host = hostOf(winOf(e))
    if (host) {
      host.activeId = site.id
      host.open = true
      save()
      ensureSiteLoaded(host)
      layoutHost(host)
    } else {
      state.activeId = site.id
      state.open = true
      save()
    }
    broadcast()
    return { ok: true, state: snap(host) }
  })

  ipcMain.handle('fxk:sb:remove', (e, { id }) => { removeSite(id); return snap() })

  ipcMain.handle('fxk:sb:rename', (e, { id, name }) => {
    const site = state.sites.find((s) => s.id === id)
    if (site) { site.name = String(name || '').slice(0, 40) || site.name; save(); broadcast() }
    return snap()
  })

  // 图标条长按拖拽排序（鱼仔 m01715）：壳里本地重排完一次性提交整个 id 顺序
  ipcMain.handle('fxk:sb:reorder', (e, { ids } = {}) => {
    if (!Array.isArray(ids) || !ids.length) return snap()
    const byId = new Map(state.sites.map((s) => [s.id, s]))
    const next = ids.map((id) => byId.get(id)).filter(Boolean)
    for (const s of state.sites) if (!next.includes(s)) next.push(s) // 兜底：没提到的保持原样排在后面
    state.sites = next
    save()
    broadcast()
    for (const h of hosts.values()) layoutHost(h)
    return snap()
  })

  ipcMain.handle('fxk:sb:move', (e, { id, dir }) => {
    const i = state.sites.findIndex((s) => s.id === id)
    const j = i + (dir === 'up' ? -1 : 1)
    if (i >= 0 && j >= 0 && j < state.sites.length) {
      const [s] = state.sites.splice(i, 1)
      state.sites.splice(j, 0, s)
      save(); broadcast()
    }
    return snap()
  })

  // 站点页的导航指令（面板头上的刷新/后退，添加网站时想先看看当前页）
  ipcMain.handle('fxk:sb:nav', (e, { action, url }) => {
    const host = hostOf(winOf(e))
    const aid = hostActiveId(host)
    const rec = host && aid ? host.sites.get(aid) : null
    if (!rec) return false
    const wc = rec.wc
    try {
      if (action === 'reload') wc.reload()
      else if (action === 'back') wc.navigationHistory?.goBack?.()
      else if (action === 'forward') wc.navigationHistory?.goForward?.()
      else if (action === 'url' && url) wc.loadURL(normalizeUrl(url))
      return true
    } catch { return false }
  })

  ipcMain.handle('fxk:sb:current-tab-url', () => ({ url: currentTabUrl() }))

  // 侧栏网站在当前容器里新开一个页签（登录态不共享，但能拿到大屏体验）
  ipcMain.handle('fxk:sb:open-in-tab', (e, { url } = {}) => {
    const host = hostOf(winOf(e))
    const target = normalizeUrl(url) || (hostActiveSite(host)?.url || '')
    if (!target) return false
    try { deps.createTab?.(target); return true } catch { return false }
  })

  // 壳里的诊断打点（拖拽调宽出问题时用 FXB_SIDEBAR_TRACE=1 看主进程日志）
  ipcMain.on('fxk:sb:log', (e, m) => { console.log('[sb-shell]', m) })

  ipcMain.on('fxk:sb:drag', (e, { on } = {}) => {
    const host = hostOf(winOf(e))
    if (!host) return
    host.dragging = !!on
    layoutHost(host)
  })

  // 侧栏开关项（当前只有「收起后继续播放」一项）
  ipcMain.handle('fxk:sb:settings', (e, patch = {}) => {
    let changed = false
    if (patch && typeof patch.keepPlaying === 'boolean' && patch.keepPlaying !== !!state.settings.keepPlaying) {
      state.settings = { ...state.settings, keepPlaying: patch.keepPlaying }
      changed = true
    }
    if (changed) {
      save()
      for (const h of hosts.values()) layoutHost(h)
      broadcast()
    }
    return snap()
  })

  /**
   * 站点图标的右键菜单 —— 用 Electron 原生菜单弹，不用壳里的 DOM 菜单。
   * 为什么：壳的 DOM 菜单会被原生站点视图盖住（一弹就白屏），而且 #menu 用 right 定位，
   * 相对面板右边缘又减了一次 rail 宽，位置横向偏 46px（鱼仔 m01480「弹层位置没有跟随图标」）。
   * 原生命中还有个好处：面板收起时也能弹（壳的图标条常驻），不需要先展开。
   */
  ipcMain.handle('fxk:sb:site-menu', (e, payload = {}) => {
    const win = winOf(e)
    const host = hostOf(win)
    if (!win || !host) return false
    const site = state.sites.find((s) => s.id === payload.id)
    if (!site) return false
    const isOpen = isHostOpen(host) && hostActiveId(host) === site.id
    // 每个站点现在各有自己的页面：菜单里所有动作都只作用于这一个站点的 WebContents
    const rec = host.sites.get(site.id) || null
    const isLive = !!rec && running.has(site.id)
    const canBack = (() => {
      try { return !!(rec && rec.wc.navigationHistory?.canGoBack?.()) } catch { return false }
    })()
    const currentUrl = (() => { try { return (rec && safeUrl(rec.wc)) || site.url } catch { return site.url } })()

    const menu = Menu.buildFromTemplate([
      { label: isOpen ? '收起' : '展开', click: () => { if (isOpen) toggle(win, false); else activate(site.id, win) } },
      { label: '在标签页打开', click: () => { try { deps.createTab?.(currentUrl) } catch {} } },
      { label: '后退', enabled: canBack, click: () => { try { rec?.wc.navigationHistory?.goBack?.() } catch {} } },
      { label: '刷新', enabled: isLive, click: () => { try { rec?.wc.reload?.() } catch {} } },
      { type: 'separator' },
      {
        // 鱼仔 m01715：把原来管理面板里的「收起后继续播放」搬到右键菜单。
        // t62（鱼仔 m02710）：语义收窄成「只管收起侧栏」—— 侧栏里切站点、主窗口切页签一律暂停，
        // 与这个开关无关。文案必须让人一眼看出区别，否则会以为打开它就能让切走的站点继续跑。
        label: '收起侧栏时继续播放',
        type: 'checkbox',
        checked: !!(state.settings && state.settings.keepPlaying),
        sublabel: '只对「收起侧栏」生效；切站点或切页签仍会暂停',
        click: (item) => {
          state.settings = { ...state.settings, keepPlaying: !!item.checked }
          save()
          broadcast()
          for (const h of hosts.values()) layoutHost(h)
        },
      },
      {
        // 0.5.48（鱼仔 m01838）：关闭 = 页面彻底销毁，右下角运行圆点消失，后台不再加载
        label: '关闭网页',
        enabled: isLive,
        sublabel: isLive ? '销毁页面，停止后台加载' : '这个网站当前没有打开',
        click: () => closeSite(site.id, win),
      },
      { type: 'separator' },
      {
        label: '重命名…',
        click: () => { try { host.wc.send('fxk:sb:open-sheet', { mode: 'rename', id: site.id }) } catch {} },
      },
      {
        label: '从侧边栏移除',
        click: () => {
          const pick = dialog.showMessageBoxSync(win, {
            type: 'warning',
            buttons: ['移除', '取消'],
            defaultId: 1,
            cancelId: 1,
            message: '从侧边栏移除「' + site.name + '」？',
            detail: '只是从这里撤掉入口，网站自己的登录态不受影响。',
          })
          if (pick === 0) removeSite(site.id)
        },
      },
    ])

    // 壳视图在窗口里的偏移：收起时就是 rail 的位置；展开时壳还铺着面板，要减掉面板宽
    const r = host.rail || { x: 0, y: 0 }
    // 菜单跟着当前站点的面板宽度摆（每站点宽度可以不同）
    const panelW = isHostOpen(host) ? widthOf(hostActiveId(host), win) : 0
    const ox = host.dragging ? 0 : Math.round(r.x - panelW)
    const oy = Math.round(r.y)
    menu.popup({
      window: win,
      x: Math.round(ox + (Number(payload.x) || 0)),
      y: Math.round(oy + (Number(payload.y) || 0)),
    })
    return true
  })

  ipcMain.handle('fxk:sb:hibernate', (e, { id } = {}) => {
    closeSite(id, winOf(e))
    return { ...state, theme: theme(), running: [...running] }
  })

  ipcMain.handle('fxk:sb:wake', (e, { id } = {}) => {
    activate(id, winOf(e))
    return { ...state, theme: theme(), running: [...running] }
  })

  ipcMain.handle('fxk:sb:focus-site', (e) => {
    const host = hostOf(winOf(e))
    try { const aid = hostActiveId(host); const r = host && aid ? host.sites.get(aid) : null; r?.wc?.focus() } catch {}
    return true
  })
}

function currentTabUrl () {
  try { return deps.currentTabUrl?.() || '' } catch { return '' }
}

export function stateOf () {
  return { ...state, theme: theme(), running: [...running], unread: Object.fromEntries(unreadMap) }
}

export function debugInfo () {
  return [...hosts.values()].map((h) => ({
    winId: h.win?.id ?? null,
    ready: h.ready,
    rail: h.rail,
    running: [...running],
    // t62：暂停状态必须能机读（「看起来没动静」不算）。暂停原因、是否已静音、是否已降速都在这里。
    mainTab: (() => { try { return activeTabId() } catch (e) { return '' } })(),
    tabContext: h.tabContext || '',
    openSites: [...h.sites.entries()].map(([id, s]) => ({
      id,
      url: safeUrl(s.wc).slice(0, 120),
      loading: s.wc.isLoading(),
      visible: (() => { try { return !!s.view.getVisible() } catch (e) { return false } })(),
      paused: !!s.paused,
      reasons: [...(s.reasons || [])],
      muted: (() => { try { return !!s.wc.isAudioMuted() } catch (e) { return null } })(),
      throttled: !!s.throttled,
    })),
  }))
}

export function destroyWindow (win) {
  const host = hostOf(win)
  if (!host) return
  hosts.delete(win.id)
  for (const [id, rec] of host.sites) {
    stopPauseGuard(rec)
    try { if (!rec.wc.isDestroyed()) rec.wc.close() } catch {}
    running.delete(id)
  }
  host.sites.clear()
  try { host.win?.contentView.removeChildView(host.view) } catch {}
  try { if (!host.wc.isDestroyed()) host.wc.close() } catch {}
}
