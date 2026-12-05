/**
 * 容器拖出独立窗口时的跨屏悬浮预览窗。
 *
 * 为什么必须用独立 BrowserWindow 而不是主窗口内的 DOM ghost：
 * 1. Electron 原生 WebContentsView 永远画在主窗口 DOM 上层，DOM ghost 拖出顶栏立刻被网页视图遮盖；
 * 2. 主窗口 DOM 无法越过窗口边界，拖到副屏时预览直接消失；
 * 3. 透明无边框、click-through、alwaysOnTop('screen-saver') 的原生小窗可以：
 *    - 浮在所有 WebContentsView 之上绝不被遮盖；
 *    - 跟随 screen.getCursorScreenPoint() 平滑跨越多块屏幕；
 *    - 展示完整的「迷你窗口」卡片 + 容器实时页面截图预览。
 */
import { BrowserWindow, screen } from 'electron'

const PREVIEW_W = 304
const PREVIEW_H = 216
const CURSOR_OFFSET_X = 104
const CURSOR_OFFSET_Y = 26

const PREVIEW_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: transparent;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    user-select: none;
  }
  .wrap {
    width: 100%; height: 100%; padding: 12px;
  }
  .card {
    width: 100%; height: 100%;
    border-radius: 12px;
    overflow: hidden;
    background: rgba(248, 250, 252, 0.96);
    border: 1.5px solid rgba(59, 130, 246, 0.55);
    box-shadow: 0 14px 32px rgba(15, 23, 42, 0.28), 0 2px 8px rgba(15, 23, 42, 0.12);
    display: flex; flex-direction: column;
  }
  .bar {
    height: 32px; flex: none;
    display: flex; align-items: center; gap: 7px;
    padding: 0 10px;
    background: linear-gradient(180deg, #f1f5f9 0%, #e2e8f0 100%);
    border-bottom: 1px solid rgba(15, 23, 42, 0.08);
  }
  .lights { display: flex; gap: 5px; flex: none; }
  .lights span { width: 8px; height: 8px; border-radius: 50%; display: block; }
  .lights .r { background: #ff5f56; }
  .lights .y { background: #ffbd2e; }
  .lights .g { background: #27c93f; }
  .dot {
    width: 8px; height: 8px; border-radius: 50%; flex: none;
    background: #3b82f6;
  }
  .name {
    font-size: 12px; font-weight: 600; color: #0f172a;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    flex: 1; min-width: 0;
  }
  .tag {
    font-size: 10px; font-weight: 600; color: #2563eb;
    background: rgba(37, 99, 235, 0.12);
    border-radius: 999px; padding: 2px 7px; flex: none;
  }
  .body {
    flex: 1; min-height: 0; position: relative;
    background: #ffffff;
    display: flex; align-items: center; justify-content: center;
  }
  .shot {
    width: 100%; height: 100%; object-fit: cover; object-position: top left;
    display: none;
  }
  .shot.ready { display: block; }
  .placeholder {
    display: flex; flex-direction: column; align-items: center; gap: 6px;
    color: #64748b; font-size: 11.5px;
  }
  .placeholder.hide { display: none; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="card" id="card">
      <div class="bar">
        <div class="lights"><span class="r"></span><span class="y"></span><span class="g"></span></div>
        <span class="dot" id="dot"></span>
        <span class="name" id="name">容器</span>
        <span class="tag">独立窗口</span>
      </div>
      <div class="body">
        <img class="shot" id="shot" alt="" />
        <div class="placeholder" id="ph">松手拆分为独立窗口</div>
      </div>
    </div>
  </div>
  <script>
    window.__setPreview = function (p) {
      if (!p) return;
      if (p.name != null) document.getElementById('name').textContent = String(p.name);
      if (p.color) {
        document.getElementById('dot').style.background = p.color;
        document.getElementById('card').style.borderColor = p.color;
      }
      var img = document.getElementById('shot');
      var ph = document.getElementById('ph');
      if (p.shot) {
        img.src = p.shot;
        img.classList.add('ready');
        ph.classList.add('hide');
      } else if (p.clearShot) {
        img.removeAttribute('src');
        img.classList.remove('ready');
        ph.classList.remove('hide');
      }
    };
  </script>
</body>
</html>`

export function createDragPreview ({ captureContainerShot }) {
  let win = null
  let ready = false
  let activeToken = 0
  let pendingUpdate = null

  function ensureWindow () {
    if (win && !win.isDestroyed()) return win
    ready = false
    win = new BrowserWindow({
      width: PREVIEW_W,
      height: PREVIEW_H,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      focusable: false,
      show: false,
      hasShadow: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: {
        contextIsolation: false,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    })
    try { win.setIgnoreMouseEvents(true, { forward: true }) } catch {}
    try { win.setAlwaysOnTop(true, 'screen-saver') } catch {}
    try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }) } catch {}

    win.webContents.once('did-finish-load', () => {
      ready = true
      if (pendingUpdate) {
        const p = pendingUpdate
        pendingUpdate = null
        pushData(p)
      }
    })
    win.on('closed', () => { win = null; ready = false })
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PREVIEW_HTML))
    return win
  }

  function pushData (data) {
    if (!win || win.isDestroyed()) return
    if (!ready) {
      pendingUpdate = { ...(pendingUpdate || {}), ...data }
      return
    }
    try {
      void win.webContents.executeJavaScript(`window.__setPreview(${JSON.stringify(data)})`)
    } catch {}
  }

  function positionAtCursor (fallbackPoint) {
    if (!win || win.isDestroyed()) return
    let pt = null
    try { pt = screen.getCursorScreenPoint() } catch {}
    const cx = Number.isFinite(pt?.x) ? pt.x : (Number.isFinite(fallbackPoint?.x) ? fallbackPoint.x : 0)
    const cy = Number.isFinite(pt?.y) ? pt.y : (Number.isFinite(fallbackPoint?.y) ? fallbackPoint.y : 0)
    try {
      win.setBounds({
        x: Math.round(cx - CURSOR_OFFSET_X),
        y: Math.round(cy - CURSOR_OFFSET_Y),
        width: PREVIEW_W,
        height: PREVIEW_H,
      }, false)
    } catch {}
  }

  function start ({ id, name, color, x, y } = {}) {
    const token = ++activeToken
    const w = ensureWindow()
    pushData({ name: name || id || '容器', color: color || '#3b82f6', clearShot: true })
    positionAtCursor({ x, y })
    try {
      w.setAlwaysOnTop(true, 'screen-saver')
      w.showInactive()
    } catch {}
    if (id && typeof captureContainerShot === 'function') {
      void Promise.resolve(captureContainerShot(id)).then((shot) => {
        if (token !== activeToken || !shot) return
        pushData({ shot })
      }).catch(() => {})
    }
  }

  function move (point) {
    if (!win || win.isDestroyed() || !activeToken) return
    positionAtCursor(point)
    try {
      if (!win.isVisible()) win.showInactive()
    } catch {}
  }

  function stop () {
    activeToken++
    pendingUpdate = null
    if (win && !win.isDestroyed()) {
      try { win.hide() } catch {}
    }
  }

  function destroy () {
    activeToken++
    pendingUpdate = null
    if (win && !win.isDestroyed()) {
      try { win.destroy() } catch {}
    }
    win = null
    ready = false
  }

  return { start, move, stop, destroy }
}
