/**
 * 应用级快捷键（⌘T 新页签、⇧⌘A 标签搜索、⌘1..9 直切页签…）。
 *
 * 为什么要在主进程拦：焦点在 <webview> 里时按键先到网页，Chromium 会自己吃掉一部分组合
 * （⌘1 之类），渲染层根本收不到。只有 before-input-event 里 preventDefault 再转发给壳，
 * 才能保证「不管焦点在地址栏、侧栏还是网页里，行为一致」。
 * 与已有的 ⌘W / ⌘±0 同一套范式（见 index.js 的 hookCloseTabKey / hookZoomKeys）。
 */
import { BrowserWindow } from 'electron'
import * as glanceHost from './glance-host.js'

// 同一次按键壳页面和 webview 会各报一次，短时间去重
const DEDUP_MS = 220
const lastAt = new Map()

// 查找条是否打开（渲染层通过 IPC 同步过来）：只有打开时才拦截 Escape，
// 否则会把网页自己的 Esc（关弹窗/取消编辑）吃掉。
let findOpen = false
export function setFindOpen(v) { findOpen = !!v }

// 焦点是否落在网页里的代码编辑器（Monaco / CodeMirror / Ace）。
// 由 preload（src/preload/editor-focus.cjs）上报，key 是 webContents.id。
// 为什么要有这个集合：编辑器自带的搜索面板能搜全文，而应用的查找栏走 findInPage，
// 只搜 DOM 里已渲染的行 —— 虚拟滚动下等于只能搜到眼前几行，所以编辑器里要让位。
const editorFocused = new Set()
export function setEditorFocus(wcId, editing) {
  if (!wcId) return
  if (editing) editorFocused.add(wcId)
  else editorFocused.delete(wcId)
}

// 编辑器里的 ⌘F 由谁来搜：'editor' = 找栏调 Ace/Monaco 自己的 API 搜全文（默认）；
// 'app' = 一律走 findInPage（只能搜到已渲染的可见行，几千行的函数基本没用）。
// 注意：不再把 ⌘F 直接放行给页面 —— 纷享的 Ace 封装没启用 searchbox（页面上没有 .ace_search），
// 放行等于按了没反应，实测后改成「应用查找栏 + 编辑器全文搜索」。
let editorFindMode = 'editor'
export function setEditorFindMode(mode) { editorFindMode = mode === 'app' ? 'app' : 'editor' }
export function getEditorFindMode() { return editorFindMode }

/** 把一次按键翻译成应用级动作名；不是应用级快捷键就返回 null。 */
export function appKeyName(input) {
  if (!input || input.type !== 'keyDown') return null
  if (findOpen && String(input.key || '') === 'Escape') return 'close-find'
  // ---------- Alt 单键（不带 Ctrl / Meta）：右侧栏快捷取用（F3）----------
  // 为什么放在 meta 判定之前：这几个键本来就不带 ⌘/Ctrl，先算 meta 会被直接 return null。
  // 为什么主要看 code：macOS 上 ⌥S 的 input.key 是 'ß'、⌥1 是 '¡'，靠 key 匹配不上。
  if (input.alt && !input.control && !input.meta) {
    const ak = String(input.key || '').toLowerCase()
    const ac = String(input.code || '')
    if (ac === 'KeyS' || ak === 's' || ak === 'ß') return 'sidebar-toggle-last'
    const siteDigit = /^(?:Digit|Numpad)([1-9])$/.exec(ac) || /^([1-9])$/.exec(ak)
    if (siteDigit && siteDigit[1]) return 'sidebar-site-' + siteDigit[1]
    return null
  }
  const meta = process.platform === 'darwin' ? !!input.meta : !!input.control
  if (!meta) return null
  // ⌥⌘F / Ctrl+Alt+F：强制用应用查找栏（编辑器里 ⌘F 默认让给页面自带的搜索）
  if (input.alt && (input.shift !== true)) {
    const ak = String(input.key || '').toLowerCase()
    const ac = String(input.code || '')
    if (ak === 'ƒ' || ak === 'f' || ac === 'KeyF') return 'find-bar-force'
    return null
  }
  if (input.alt) return null
  const key = String(input.key || '')
  const code = String(input.code || '')
  const k = key.toLowerCase()
  const shift = !!input.shift
  if (shift && k === 'a') return 'palette'
  if (shift && (k === 't' || code === 'KeyT')) return 'reopen-tab'
  if (!shift && (k === 't' || code === 'KeyT')) return 'new-tab'
  if (!shift && (k === 'b' || code === 'KeyB')) return 'toggle-sidebar'
  if (shift && (k === 'b' || code === 'KeyB')) return 'toggle-rail'
  // macOS 上 ⇧⌘[ 的 input.key 是 '{'，靠 code 兜底
  // ⌘[ / ⌘] 后退/前进（t49 S12）：这是浏览器最通用的两个组合键，离开浏览器也按肌肉记忆按，
  // 旧版本只认了 ⇧⌘[ / ⇧⌘]（切容器），不带 shift 的这两个键一直没映射，按下去毫无反应。
  // 两套靠 shift 区分，互不抢键；macOS 上 ⇧⌘[ 的 input.key 是 '{'，无 shift 分支只用 key 本身。
  if (!shift && (code === 'BracketLeft' || k === '[')) return 'nav-back'
  if (!shift && (code === 'BracketRight' || k === ']')) return 'nav-forward'
  if (shift && (code === 'BracketLeft' || k === '[' || k === '{')) return 'prev-container'
  if (shift && (code === 'BracketRight' || k === ']' || k === '}')) return 'next-container'
  if (shift && (k === 'e' || code === 'KeyE')) return 'toggle-split'
  // 焦点在网页里也要能用：⌘F 查找、⌘R 刷新、⌘L 地址栏、⌘N 新建容器
  // ⌘, 设置（macOS 全平台约定）、⌘K 聚焦地址栏并展开补全、⌘H 回主页（新标签页）
  if (!shift && (k === ',' || code === 'Comma')) return 'open-settings'
  if (!shift && (k === 'k' || code === 'KeyK')) return 'omni-suggest'
  if (!shift && (k === 'h' || code === 'KeyH')) return 'home-tab'
  if (!shift && (k === 'f' || code === 'KeyF')) return 'find-bar'
  // ⇧⌘R 强制刷新（忽略缓存，t49 S12）：必须排在 ⌘R 之前，且带 shift 判断，
  // 否则会被上一行的 !shift 分支吃掉。
  if (shift && (k === 'r' || code === 'KeyR')) return 'reload-hard'
  if (!shift && (k === 'r' || code === 'KeyR')) return 'reload-page'
  if (!shift && (k === 'l' || code === 'KeyL')) return 'focus-omni'
  if (!shift && (k === 'n' || code === 'KeyN')) return 'new-container'
  // 收藏夹 / 历史 / 下载（对标 Edge：⌘D 收藏、⇧⌘O 收藏夹管理、⌘Y 历史、⌘J 下载）
  if (!shift && (k === 'd' || code === 'KeyD')) return 'bookmark-current'
  if (shift && (k === 'o' || code === 'KeyO')) return 'favorites-panel'
  if (!shift && (k === 'y' || code === 'KeyY')) return 'history-panel'
  if (!shift && (k === 'j' || code === 'KeyJ')) return 'downloads-panel'
  if (!shift && /^[1-9]$/.test(k)) return 'tab-' + k
  return null
}

/** 给一个 webContents 挂应用级快捷键拦截。send(name) 由主进程转给渲染层执行。 */
export function hookAppKeys(wc, send) {
  if (!wc || wc.__fxkAppKeys) return
  wc.__fxkAppKeys = true
  wc.on('before-input-event', (ev, input) => {
    // Esc 优先关轻预览（F4）：Glance 浮窗开着时先把浮窗关掉并吃掉这次 Esc，
    // 不能让它漏给网页（否则会出现「网页弹窗关了、浮窗还在」）。
    if (input && input.type === 'keyDown' && String(input.key || '') === 'Escape') {
      try {
        const win = BrowserWindow.fromWebContents(wc)
        if (win && glanceHost.isGlanceOpen(win)) {
          ev.preventDefault()
          glanceHost.closeGlance(win)
          return
        }
      } catch {}
    }
    const name = appKeyName(input)
    if (!name) return
    try { ev.preventDefault() } catch {}
    const now = Date.now()
    if (now - (lastAt.get(name) || 0) < DEDUP_MS) return
    lastAt.set(name, now)
    try { send(name) } catch {}
  })
}
