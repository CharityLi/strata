/**
 * 页面缩放、滚轮缩放与壳级关闭页签快捷键（从 index.js 拆出）。
 */
import { webContents } from 'electron'

const ZOOM_STEP = 0.1
const ZOOM_MIN = 0.3
const ZOOM_MAX = 3

export function createZoomAndKeys ({
  getMainWindow,
  getManager,
  ipcMain,
  setFindOpen,
  setEditorFocus,
}) {
  const zoomDedupe = new Map()
  const zoomLastAt = new Map()
  const wheelIpcAt = new Map()
  const wheelThrottle = new Map()
  const zoomStats = { wheel: 0, lastDir: null, lastAt: 0, byMouse: 0, byChanged: 0 }
  try { globalThis.__fxkZoomStats = zoomStats } catch {}

  let lastCloseTabAt = 0

  function zoomTarget () {
    const mainWindow = getMainWindow()
    const manager = getManager()
    try {
      const focused = webContents.getFocusedWebContents()
      if (focused && focused.id !== mainWindow?.webContents.id) {
        const tid = manager?.tabIdOfWebContents?.(focused.id)
        if (tid) return { tabId: tid, wc: focused }
      }
    } catch {}
    const c = manager?.activeId ? manager.get(manager.activeId) : null
    const tabId = c?.activeTabId || null
    const wid = tabId ? manager.webContentsIdOf(tabId) : null
    return { tabId, wc: wid ? webContents.fromId(wid) : null }
  }

  function applyZoomTo (wc, tabId, mode, src) {
    if (!wc) return null
    const manager = getManager()
    const mainWindow = getMainWindow()
    const throttleKey = tabId || ('wc:' + wc.id)
    const tNow = Date.now()
    if (tNow - (zoomLastAt.get(throttleKey) || 0) < 40) return null
    zoomLastAt.set(throttleKey, tNow)

    const cur = tabId ? manager?.tabZoom?.(tabId) ?? 1 : (wc.getZoomFactor?.() || 1)
    let next = cur
    if (mode === 'in') next = Math.min(ZOOM_MAX, Math.round((cur + ZOOM_STEP) * 100) / 100)
    else if (mode === 'out') next = Math.max(ZOOM_MIN, Math.round((cur - ZOOM_STEP) * 100) / 100)
    else next = 1

    const percent = Math.round(next * 100)
    const prev = zoomDedupe.get(throttleKey)
    const now = Date.now()
    if (prev && now - prev.ts < 60 && prev.percent === percent) return percent
    zoomDedupe.set(throttleKey, { percent, ts: now })

    try { wc.setZoomFactor(next) } catch (e) { console.error('[zoom] setZoomFactor', e?.message); return null }
    if (tabId) { try { manager?.setTabZoom?.(tabId, next) } catch {} }
    try { mainWindow?.webContents.send('fxk:zoom-hint', { percent, tabId: tabId || null }) } catch {}
    console.log('[zoom]', mode, tabId || '-', percent + '%', 'src=' + (src || '?'))
    return percent
  }

  function applyZoom (mode, src) {
    const { tabId, wc } = zoomTarget()
    return applyZoomTo(wc, tabId, mode, src || 'applyZoom')
  }

  function zoomKeyMode (input) {
    if (!input || input.type !== 'keyDown') return null
    const mod = process.platform === 'darwin' ? input.meta : input.control
    if (!mod || input.alt) return null
    const key = String(input.key || '')
    const code = String(input.code || '')
    if (key === '=' || key === '+' || key === 'Add' || code === 'Equal' || code === 'NumpadAdd') return 'in'
    if (key === '-' || key === '_' || key === 'Subtract' || code === 'Minus' || code === 'NumpadSubtract') return 'out'
    if (key === '0' || code === 'Digit0' || code === 'Numpad0') return 'reset'
    return null
  }

  function hookZoomKeys (wc) {
    if (!wc || wc.__fxkZoom) return
    wc.__fxkZoom = true
    wc.on('before-input-event', (ev, input) => {
      const mode = zoomKeyMode(input)
      if (!mode) return
      try { ev.preventDefault() } catch {}
      const tid = getManager()?.tabIdOfWebContents?.(wc.id) || null
      applyZoomTo(wc, tid, mode, 'key')
    })
  }

  function wheelModifier (mods) {
    const m = mods || []
    if (m.includes('alt')) return false
    return m.includes('meta') || m.includes('command') || m.includes('cmd') || m.includes('control') || m.includes('ctrl')
  }

  function hookWheelZoom (wc, tabIdHint) {
    if (!wc || wc.__fxkWheelZoom) return
    wc.__fxkWheelZoom = true
    const tidOf = () => (typeof tabIdHint === 'function' ? tabIdHint() : tabIdHint) || getManager()?.tabIdOfWebContents?.(wc.id) || null
    const fire = (dir, via) => {
      const now = Date.now()
      if (now - (wheelThrottle.get(wc.id) || 0) < 120) return
      wheelThrottle.set(wc.id, now)
      zoomStats.wheel++
      zoomStats.lastDir = dir
      zoomStats.lastAt = now
      if (via === 'mouse') zoomStats.byMouse++
      else zoomStats.byChanged++
      applyZoomTo(wc, tidOf(), dir, 'wheel:' + via)
    }
    wc.on('before-mouse-event', (ev, mouse) => {
      if (!mouse || mouse.type !== 'mouseWheel') return
      if (!wheelModifier(mouse.modifiers)) return
      const dy = typeof mouse.deltaY === 'number' ? mouse.deltaY : (mouse.wheelTicksY || 0)
      if (!dy) return
      try { ev.preventDefault() } catch {}
      fire(dy < 0 ? 'in' : 'out', 'mouse')
    })
    wc.on('zoom-changed', (ev, dir) => {
      try { ev.preventDefault() } catch {}
      fire(dir === 'in' ? 'in' : 'out', 'changed')
    })
  }

  function sendAppKey (name) {
    try { getMainWindow()?.webContents.send('fxk:shortcut:app', { name }) } catch {}
  }

  function closeTabKeyHit (input) {
    if (!input || input.type !== 'keyDown') return false
    const mod = process.platform === 'darwin' ? input.meta : input.control
    if (!mod || input.alt) return false
    const key = String(input.key || '').toLowerCase()
    const code = String(input.code || '')
    return key === 'w' || code === 'KeyW'
  }

  function closeActiveTabFromKey (src) {
    const now = Date.now()
    if (now - lastCloseTabAt < 150) return
    lastCloseTabAt = now
    const manager = getManager()
    const c = manager?.activeId ? manager.get(manager.activeId) : null
    const tabId = c?.activeTabId || null
    if (!c || !tabId) return
    console.log('[shortcut] close-tab', tabId, 'src=' + (src || '?'))
    try { getMainWindow()?.webContents.send('fxk:shortcut:close-tab', { containerId: c.id, tabId }) } catch {}
  }

  function hookCloseTabKey (wc) {
    if (!wc || wc.__fxkCloseKey) return
    wc.__fxkCloseKey = true
    wc.on('before-input-event', (ev, input) => {
      if (!closeTabKeyHit(input)) return
      try { ev.preventDefault() } catch {}
      closeActiveTabFromKey('key')
    })
  }

  try {
    ipcMain.handle('fxk:shell:focus', () => {
      try { getMainWindow()?.webContents.focus() } catch {}
      return true
    })
    ipcMain.handle('fxk:find:state', (_e, { open }) => { setFindOpen(open); return true })
    ipcMain.on('fxk:editor-focus', (e, p) => setEditorFocus(e.sender.id, !!(p && p.editing)))
  } catch {}

  return {
    applyZoom,
    applyZoomTo,
    hookZoomKeys,
    hookWheelZoom,
    hookCloseTabKey,
    sendAppKey,
    wheelIpcAt,
    zoomStats,
  }
}
