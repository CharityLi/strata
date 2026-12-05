/**
 * 原生系统右键菜单（替代 DOM 克隆右键菜单）。
 *
 * 优势：
 *  · 系统级图层，天然浮在 WebContentsView 之上，零遮挡、零焦点错乱；
 *  · 原生 macOS 毛玻璃与键盘导航（↑↓ / Enter / Esc / 子菜单自动翻转）；
 *  · 渲染层只需传 JSON 描述的菜单树，返回用户点击的 action id（取消返回 null）。
 */
import { BrowserWindow, Menu, nativeImage } from 'electron'

const swatchCache = new Map()

/** 为颜色选项生成 12×12 圆点图标（纯 SVG dataURL → nativeImage） */
function colorSwatchIcon (hex) {
  if (!hex || typeof hex !== 'string') return undefined
  if (swatchCache.has(hex)) return swatchCache.get(hex)
  try {
    const safe = hex.replace(/[^#0-9a-zA-Z(),.\s]/g, '')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.5" fill="${safe}" stroke="rgba(0,0,0,0.18)" stroke-width="1"/></svg>`
    const img = nativeImage.createFromDataURL('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'))
    swatchCache.set(hex, img)
    return img
  } catch {
    return undefined
  }
}

export function registerNativeMenuIpc ({ ipcMain }) {
  ipcMain.handle('fxk:menu:popup', (e, payload = {}) => {
    const items = Array.isArray(payload.items) ? payload.items : []
    if (!items.length) return Promise.resolve(null)
    const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow() || undefined

    return new Promise((resolve) => {
      let settled = false
      const done = (val) => {
        if (settled) return
        settled = true
        resolve(val)
      }

      const build = (list) => list.map((it) => {
        if (!it || it.type === 'separator') return { type: 'separator' }
        const entry = {
          label: String(it.label || ''),
          enabled: it.enabled !== false,
        }
        if (it.sublabel) entry.sublabel = String(it.sublabel)
        if (it.type === 'checkbox' || it.type === 'radio') {
          entry.type = it.type
          entry.checked = !!it.checked
        }
        if (it.color) {
          const icon = colorSwatchIcon(it.color)
          if (icon) entry.icon = icon
        }
        if (Array.isArray(it.submenu) && it.submenu.length) {
          entry.submenu = build(it.submenu)
        } else if (it.id != null) {
          entry.click = () => done({ id: it.id, value: it.value ?? null })
        }
        return entry
      })

      try {
        const menu = Menu.buildFromTemplate(build(items))
        const opts = {
          window: win,
          callback: () => setTimeout(() => done(null), 20),
        }
        if (Number.isFinite(payload.x) && Number.isFinite(payload.y)) {
          opts.x = Math.round(payload.x)
          opts.y = Math.round(payload.y)
        }
        menu.popup(opts)
      } catch (err) {
        console.error('[native-menu] popup failed', err?.message)
        done(null)
      }
    })
  })
}
