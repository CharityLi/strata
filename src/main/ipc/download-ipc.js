/**
 * 下载引擎与剪贴板文件复制 IPC（从 index.js 拆出）。
 */
import { BrowserWindow, clipboard, nativeImage, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { ensureYtDlp, ytdlpPath, ffmpegDir } from '../downloader/ytdlp.js'
import { copyDownloadFileToClipboard } from '../clipboard-file.js'

const THUMB_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.tif', '.tiff', '.heic', '.svg'])
const THUMB_MAX_CACHE = 60
const thumbCache = new Map() // key: `${savePath}:${mtimeMs}` -> dataUrl

function buildImageThumb (savePath) {
  try {
    if (!savePath) return null
    const ext = path.extname(savePath).toLowerCase()
    if (!THUMB_EXTS.has(ext)) return null
    const st = fs.statSync(savePath)
    if (!st.isFile() || st.size === 0 || st.size > 25 * 1024 * 1024) return null
    const key = `${savePath}:${st.mtimeMs}`
    if (thumbCache.has(key)) return thumbCache.get(key)

    let dataUrl = null
    if (ext === '.svg') {
      if (st.size <= 256 * 1024) {
        dataUrl = 'data:image/svg+xml;base64,' + fs.readFileSync(savePath).toString('base64')
      }
    } else {
      const img = nativeImage.createFromPath(savePath)
      if (img && !img.isEmpty()) {
        const size = img.getSize()
        const resized = size.width > 72 || size.height > 72
          ? img.resize(size.width >= size.height ? { width: 72, quality: 'good' } : { height: 72, quality: 'good' })
          : img
        dataUrl = resized.toDataURL()
      }
    }

    if (thumbCache.size >= THUMB_MAX_CACHE) {
      const oldest = thumbCache.keys().next().value
      if (oldest !== undefined) thumbCache.delete(oldest)
    }
    thumbCache.set(key, dataUrl)
    return dataUrl
  } catch {
    return null
  }
}

export function registerDownloadIpc ({ ipcMain, downloadService, scopeCid, getMainWindow }) {
  const dlRunner = downloadService.runner
  const pushDownloads = downloadService.pushDownloads

  downloadService.registerIpc()

  ipcMain.handle('fxk:dl:add', (_e, p) => {
    const raw = String(p?.url || '').trim()
    if (!raw) return { ok: false, error: '链接是空的' }
    const hit = /https?:\/\/[^\s"'<>]+/i.exec(raw)
    const rec = dlRunner.add({
      url: hit ? hit[0] : raw,
      filename: p?.filename || '',
      engine: p?.engine,
      via: p?.via || 'manual',
      containerId: scopeCid('downloads', p?.containerId),
    })
    if (rec.ok) pushDownloads(true)
    return rec
  })
  ipcMain.handle('fxk:dl:cancel', (_e, id) => dlRunner.cancel(id))
  ipcMain.handle('fxk:dl:engineInfo', () => ({
    ytdlpPath: ytdlpPath(),
    ytdlpReady: (() => { try { return fs.statSync(ytdlpPath()).size > 1048576 } catch { return false } })(),
    ffmpegDir: ffmpegDir(),
    active: dlRunner.activeCount(),
  }))
  ipcMain.handle('fxk:dl:installYtdlp', async () => {
    try { const p = await ensureYtDlp({ log: (...a) => console.log(...a) }); return { ok: true, path: p } }
    catch (e) { return { ok: false, error: String(e?.message || e) } }
  })
  ipcMain.handle('fxk:downloads:copyUrl', (_e, id) => {
    const d = downloadService.findRecord(id)
    if (!d?.url) return false
    clipboard.writeText(d.url)
    return true
  })
  ipcMain.handle('fxk:downloads:copyFile', (_e, id) => {
    const d = downloadService.findRecord(id)
    return copyDownloadFileToClipboard(d && d.savePath, (absPath) => {
      downloadService.forgetExists(absPath)
      pushDownloads(true)
    })
  })
  ipcMain.handle('fxk:downloads:clear', (_e, mode) => downloadService.clear(mode))

  // 快速预览（macOS 原生 Quick Look：原生支持图片、doc/docx、pdf、xlsx、pptx、音视频、文本等）
  ipcMain.handle('fxk:downloads:preview', async (_e, id) => {
    const d = downloadService.findRecord(id)
    if (!d?.savePath) return { ok: false, error: '找不到文件路径' }
    if (!fs.existsSync(d.savePath)) {
      downloadService.forgetExists(d.savePath)
      pushDownloads(true)
      return { ok: false, error: '文件已被移动或删除' }
    }
    try {
      if (process.platform === 'darwin') {
        const win = BrowserWindow.getFocusedWindow() || getMainWindow?.() || BrowserWindow.getAllWindows()[0]
        if (win && !win.isDestroyed() && typeof win.previewFile === 'function') {
          win.previewFile(d.savePath, d.filename || path.basename(d.savePath))
          return { ok: true }
        }
      }
      const err = await shell.openPath(d.savePath)
      return err ? { ok: false, error: err } : { ok: true }
    } catch (e) {
      return { ok: false, error: String(e?.message || e) }
    }
  })

  // 图片缩略图（72px 轻量缓存，供下载列表直接展示图片预览）
  ipcMain.handle('fxk:downloads:thumb', (_e, id) => {
    const d = downloadService.findRecord(id)
    if (!d?.savePath) return { ok: false }
    const dataUrl = buildImageThumb(d.savePath)
    return dataUrl ? { ok: true, dataUrl } : { ok: false }
  })
}
