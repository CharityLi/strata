/**
 * 图片标注：吃一张 PNG + 一组标注指令，用 canvas 画完吐回 PNG。
 * 主进程没有 DOM/canvas，所以在隐藏 BrowserWindow 里跑；窗口复用，退出时 closeAnnotator() 销毁。
 *
 * 标注类型（坐标是图片像素，driver 已按 scale 换算好）：
 *   rect/box   矩形框   { x, y, w, h, label?, color?, width?, fill?, radius? }
 *   ellipse    椭圆     { x, y, w, h, label?, color? }
 *   arrow      箭头     { x1, y1, x2, y2, label?, color? }
 *   line       直线     { x1, y1, x2, y2, color? }
 *   text       文字标签 { x, y, text|label, color?, bg?, fg?, size? }
 *   badge      圆形序号 { x, y, label?, color?, r? }  label 省略时自动 1,2,3…
 *   highlight  半透明块 { x, y, w, h, color?, alpha? }
 */
import { BrowserWindow } from 'electron'

// 下面这个函数会被 toString() 后丢进页面执行，不能引用外部变量。
async function drawInPage(a) {
  const img = new Image()
  img.src = 'data:image/png;base64,' + a.b64
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej })
  const W = a.w || img.naturalWidth
  const H = a.h || img.naturalHeight
  const cv = document.createElement('canvas')
  cv.width = W
  cv.height = H
  const ctx = cv.getContext('2d')
  ctx.drawImage(img, 0, 0, W, H)
  const S = a.scale || 1
  const DEF = '#ff3b30'
  const FAMILY = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei",Arial,sans-serif'
  const FONT = '600 ' + Math.round(13 * S) + 'px ' + FAMILY
  let auto = 0
  const rr = (x, y, w, h, r) => {
    r = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2)
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.arcTo(x + w, y, x + w, y + h, r)
    ctx.arcTo(x + w, y + h, x, y + h, r)
    ctx.arcTo(x, y + h, x, y, r)
    ctx.arcTo(x, y, x + w, y, r)
    ctx.closePath()
  }
  const pill = (x, y, text, color, size, noBg) => {
    ctx.font = size ? ('600 ' + Math.round(size * S) + 'px ' + FAMILY) : FONT
    const padX = 7 * S
    const tw = ctx.measureText(text).width
    const h = Math.round((size ? size * 1.5 : 20) * S)
    const w = Math.round(tw + padX * 2)
    let bx = x
    let by = y - h - 3 * S
    if (by < 0) by = y + 3 * S
    if (noBg) {
      // 无底色：白描边 + 彩色字，任何背景上都清楚，且不遮挡页面元素
      ctx.save()
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      ctx.miterLimit = 2
      ctx.lineWidth = Math.max(3 * S, (size || 13) * 0.38 * S)
      ctx.strokeStyle = 'rgba(255,255,255,0.96)'
      ctx.strokeText(text, bx + padX, by + h / 2 + 0.5 * S)
      ctx.fillStyle = color
      ctx.fillText(text, bx + padX, by + h / 2 + 0.5 * S)
      ctx.restore()
      return
    }
    ctx.fillStyle = color
    rr(bx, by, w, h, 5 * S)
    ctx.fill()
    ctx.fillStyle = '#fff'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, bx + padX, by + h / 2 + 0.5 * S)
  }
  for (let i = 0; i < a.list.length; i++) {
    const o = a.list[i] || {}
    const color = o.color || DEF
    const lw = Math.max(2, (o.width || 3) * S)
    ctx.lineWidth = lw
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.textBaseline = 'alphabetic'
    const t = String(o.type || 'rect')
    if (t === 'rect' || t === 'box') {
      const x = o.x || 0, y = o.y || 0, w = o.w || 0, h = o.h || 0
      const rad = (o.radius == null ? 6 : o.radius) * S
      if (o.fill !== false) { ctx.save(); ctx.globalAlpha = o.fillAlpha == null ? 0.1 : o.fillAlpha; rr(x, y, w, h, rad); ctx.fill(); ctx.restore() }
      if (o.dash) { ctx.save(); ctx.setLineDash((o.dash === true ? [9, 7] : String(o.dash).split(',').map(Number)).map(v => v * S)) }
      rr(x, y, w, h, rad)
      ctx.stroke()
      if (o.dash) ctx.restore()
      if (o.label) pill(x, y, String(o.label), color, o.labelSize, o.labelBg === false)
    } else if (t === 'ellipse') {
      const x = o.x || 0, y = o.y || 0, w = o.w || 0, h = o.h || 0
      ctx.save()
      ctx.beginPath()
      ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w) / 2, Math.abs(h) / 2, 0, 0, Math.PI * 2)
      if (o.fill !== false) { ctx.globalAlpha = 0.1; ctx.fill(); ctx.globalAlpha = 1 }
      ctx.stroke()
      ctx.restore()
      if (o.label) pill(x, y, String(o.label), color, o.labelSize, o.labelBg === false)
    } else if (t === 'arrow' || t === 'line') {
      const x1 = o.x1 || 0, y1 = o.y1 || 0, x2 = o.x2 || 0, y2 = o.y2 || 0
      const dashed = !!o.dash
      if (dashed) {
        ctx.save()
        ctx.setLineDash((o.dash === true ? [9, 7] : String(o.dash).split(',').map(Number)).map(v => v * S))
      }
      ctx.beginPath()
      ctx.moveTo(x1, y1)
      ctx.lineTo(x2, y2)
      ctx.stroke()
      const ang = Math.atan2(y2 - y1, x2 - x1)
      const head = Math.max((o.headSize || 11) * S, lw * 3.2)
      const headAt = (px, py, a) => {
        ctx.beginPath()
        ctx.moveTo(px, py)
        ctx.lineTo(px - head * Math.cos(a - Math.PI / 7), py - head * Math.sin(a - Math.PI / 7))
        ctx.lineTo(px - head * Math.cos(a + Math.PI / 7), py - head * Math.sin(a + Math.PI / 7))
        ctx.closePath()
        ctx.fill()
      }
      if (t === 'arrow') headAt(x2, y2, ang)
      if (o.double) headAt(x1, y1, ang + Math.PI)
      if (dashed) ctx.restore()
      if (o.label) {
        const at = o.labelAt || 'auto'
        let lx = Math.min(x1, x2)
        let ly = Math.min(y1, y2)
        if (at === 'mid') { lx = (x1 + x2) / 2; ly = (y1 + y2) / 2 }
        else if (at === 'start') { lx = x1; ly = y1 }
        else if (at === 'end') { lx = x2; ly = y2 }
        pill(lx + (o.labelDx || 0), ly + (o.labelDy || 0), String(o.label), color, o.labelSize, o.labelBg === false)
      }
    } else if (t === 'text') {
      const text = String(o.text != null ? o.text : (o.label || ''))
      const size = (o.size || 14) * S
      ctx.font = '600 ' + Math.round(size) + 'px ' + FAMILY
      const tw = ctx.measureText(text).width
      const h = Math.round(size + 12 * S)
      const x = o.x || 0, y = o.y || 0, w = tw + 14 * S
      ctx.fillStyle = o.bg || color
      rr(x, y, w, h, 5 * S)
      ctx.fill()
      ctx.fillStyle = o.fg || '#fff'
      ctx.textBaseline = 'middle'
      ctx.fillText(text, x + 7 * S, y + h / 2)
    } else if (t === 'badge') {
      auto += 1
      const text = String(o.label != null ? o.label : auto)
      const r = (o.r || 12) * S
      const cx = (o.x || 0) + (o.w ? o.w / 2 : 0)
      const cy = (o.y || 0) + (o.h ? o.h / 2 : 0)
      ctx.beginPath()
      ctx.arc(cx, cy, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,255,255,0.9)'
      ctx.lineWidth = Math.max(1, 1.5 * S)
      ctx.stroke()
      ctx.fillStyle = '#fff'
      ctx.font = '700 ' + Math.round(r * 1.15) + 'px ' + FAMILY
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(text, cx, cy + 0.5 * S)
      ctx.textAlign = 'left'
    } else if (t === 'highlight') {
      ctx.save()
      ctx.globalAlpha = o.alpha == null ? 0.22 : o.alpha
      ctx.fillStyle = color
      ctx.fillRect(o.x || 0, o.y || 0, o.w || 0, o.h || 0)
      ctx.restore()
    }
  }
  return cv.toDataURL('image/png')
}

let win = null

async function ensureWin() {
  if (win && !win.isDestroyed()) return win
  win = new BrowserWindow({
    show: false,
    width: 400,
    height: 300,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  })
  win.on('closed', () => { win = null })
  await win.loadURL('about:blank')
  return win
}

/** buf: PNG Buffer；list: 标注数组；opts: { width, height, scale } */
export async function annotate(buf, list, opts) {
  list = list || []
  opts = opts || {}
  if (!list.length) return buf
  const w = await ensureWin()
  const arg = { b64: buf.toString('base64'), list: list, w: opts.width, h: opts.height, scale: opts.scale || 1 }
  const code = '(' + drawInPage.toString() + ')(' + JSON.stringify(arg) + ')'
  const dataUrl = await w.webContents.executeJavaScript(code, true)
  const s = String(dataUrl || '')
  const i = s.indexOf('base64,')
  if (i < 0) throw new Error('annotate failed: bad dataURL')
  return Buffer.from(s.slice(i + 7), 'base64')
}

export function closeAnnotator() {
  if (win && !win.isDestroyed()) win.destroy()
  win = null
}
