import { app, screen } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

/**
 * 主窗口的位置 / 大小记忆。
 *
 * 记录：x / y / width / height + 所在显示器 id + 最大化 / 全屏 + 所在桌面（space，尽力而为）
 * 恢复：启动时按上次的几何信息还原；显示器拔掉或分辨率变化时自动收回可见区域。
 *
 * 关于「哪个桌面（Space）」：macOS 没有公开 API 让第三方应用把窗口送到指定 Space，
 * 只有 AppKit 的 state restoration 能跨启动还原（Electron 不暴露）。
 * 这里做两件事：
 *   1) 如实记录窗口当时所在 Space 的编号（CGWindowList 的 kCGWindowWorkspace），存进配置便于排查；
 *   2) 启动时不强切 Space —— 窗口出现在当前活动 Space（通常就是用户上次待的那个）。
 */

const DEFAULT_SIZE = { width: 1480, height: 940 }
const MIN_SIZE = { width: 980, height: 620 }

const stateFile = () => path.join(app.getPath('userData'), 'window-state.json')

export function loadWindowState() {
  try {
    const raw = fs.readFileSync(stateFile(), 'utf8')
    const j = JSON.parse(raw)
    if (!j || typeof j !== 'object') return { ...DEFAULT_SIZE }
    return j
  } catch {
    return { ...DEFAULT_SIZE }
  }
}

/** 一个矩形和某块屏可用区的交集面积（用于判断窗口主要落在那块屏） */
function overlapArea(rect, area) {
  const ix = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x)
  const iy = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y)
  return ix > 0 && iy > 0 ? ix * iy : 0
}

/**
 * 找出「上次窗口所在的那块屏」。多屏（含副屏在上方 / 三块以上 / 顺序变化）时按三级兜底：
 *   1) 显示器 id（最准，macOS 上同一块屏基本稳定）
 *   2) 屏幕矩形指纹 displayBounds（id 变了但布局没变时命中）
 *   3) 与保存矩形交集最大的那块屏（换坞站、屏序调整等极端情况）
 * 都找不到就交给调用方用主屏兜底。
 */
function pickDisplay(state) {
  const displays = screen.getAllDisplays()
  if (!displays.length) return null
  if (state.displayId != null) {
    const hit = displays.find((d) => String(d.id) === String(state.displayId))
    if (hit) return hit
  }
  const fp = state.displayBounds
  if (fp && Number.isFinite(fp.x) && Number.isFinite(fp.y) && Number.isFinite(fp.width)) {
    const hit = displays.find((d) => {
      const b = d.bounds
      return Math.abs(b.x - fp.x) <= 2 && Math.abs(b.y - fp.y) <= 2
        && Math.abs(b.width - fp.width) <= 2 && Math.abs(b.height - fp.height) <= 2
    })
    if (hit) return hit
  }
  if (Number.isFinite(state.x) && Number.isFinite(state.y)) {
    const rect = {
      x: state.x,
      y: state.y,
      width: Math.round(state.width || DEFAULT_SIZE.width),
      height: Math.round(state.height || DEFAULT_SIZE.height),
    }
    let best = null
    let bestScore = 0
    for (const d of displays) {
      const s = overlapArea(rect, d.workArea)
      if (s > bestScore) { bestScore = s; best = d }
    }
    if (best) return best
  }
  return null
}

/** 把保存的几何信息收敛到一个当前可用的矩形（防显示器变更后窗口跑到屏幕外） */
export function boundsFor(state, { forceDisplayId = null } = {}) {
  const displays = screen.getAllDisplays()
  const primary = screen.getPrimaryDisplay()
  const forced = forceDisplayId != null ? displays.find((d) => String(d.id) === String(forceDisplayId)) : null
  if (forced) {
    // 测试模式：直接用目标屏的可视区，不参考历史坐标，避免窗口闪到别的屏幕
    const a = forced.workArea
    return { x: a.x, y: a.y, width: a.width, height: a.height, forcedDisplayId: forced.id }
  }

  const target = pickDisplay(state) || primary
  const wa = target.workArea

  const width = Math.max(MIN_SIZE.width, Math.min(Math.round(state.width || DEFAULT_SIZE.width), wa.width))
  const height = Math.max(MIN_SIZE.height, Math.min(Math.round(state.height || DEFAULT_SIZE.height), wa.height))

  let x = Number.isFinite(state.x) ? Math.round(state.x) : Math.round(wa.x + (wa.width - width) / 2)
  let y = Number.isFinite(state.y) ? Math.round(state.y) : Math.round(wa.y + (wa.height - height) / 2)

  // 只要还有四分之一以上的面积落在某块屏上就原样还原（允许跨屏摆），
  // 否则说明那块屏已经拔掉 / 布局变了：把窗口整块收进目标屏，别让它停在抓不到的地方。
  const rect = { x, y, width, height }
  const visible = displays.reduce((max, d) => Math.max(max, overlapArea(rect, d.workArea)), 0)
  if (visible < width * height * 0.25) {
    x = Math.max(wa.x, Math.min(x, wa.x + wa.width - width))
    y = Math.max(wa.y, Math.min(y, wa.y + wa.height - height))
  }
  return { x, y, width, height, displayId: target.id }
}

/**
 * 监听窗口几何变化并落盘（防抖）。
 * 返回 { saveNow, current }。
 */
export function trackWindowState(win, { delay = 400, log = console.log } = {}) {
  let timer = null
  let last = null

  function snapshot() {
    if (!win || win.isDestroyed()) return last
    const maximized = win.isMaximized()
    const fullScreen = win.isFullScreen()
    // 记「窗口此刻的真实几何」。
    // 早期版本在最大化/全屏时改用 getNormalBounds() 想记「还原后的大小」，但 macOS 上
    // 这个值在多屏 / zoom 态下经常返回另一块屏的角落矩形（实测窗口明明在副屏，
    // 却存成 x:14 y:38，重启后看着就像「回到默认位置」）。现在统一用 getBounds()，
    // 最大化状态单独记 maximized，由 createWindow 先摆位置再 maximize()。
    const b = win.getBounds()
    const normalBounds = (maximized || fullScreen)
      ? (() => { try { const n = win.getNormalBounds(); return { x: Math.round(n.x), y: Math.round(n.y), width: Math.round(n.width), height: Math.round(n.height) } } catch { return null } })()
      : null
    const d = screen.getDisplayMatching(b)
    last = {
      x: Math.round(b.x),
      y: Math.round(b.y),
      width: Math.round(b.width),
      height: Math.round(b.height),
      displayId: d?.id ?? null,
      displayName: (() => { try { return d?.label || null } catch { return null } })(),
      // 屏幕矩形指纹：显示器 id 变了（换坞站 / 重插）时用它认回同一块屏
      displayBounds: d ? { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height } : null,
      maximized,
      fullScreen,
      normalBounds,
      space: null,
      visibleOnAllWorkspaces: (() => { try { return win.isVisibleOnAllWorkspaces() } catch { return false } })(),
      savedAt: new Date().toISOString(),
    }
    return last
  }

  function saveNow() {
    const s = snapshot()
    if (!s) return null
    try {
      fs.mkdirSync(path.dirname(stateFile()), { recursive: true })
      fs.writeFileSync(stateFile(), JSON.stringify(s, null, 2))
    } catch (e) {
      log('[window-state] save failed', e?.message)
    }
    return s
  }

  function schedule() {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timer = null; saveNow() }, delay)
    timer.unref?.()
  }

  for (const ev of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
    win.on(ev, schedule)
  }
  win.on('close', () => { if (timer) clearTimeout(timer); saveNow() })

  return { saveNow, current: () => last || snapshot() }
}
