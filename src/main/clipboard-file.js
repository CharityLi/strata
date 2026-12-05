/**
 * 剪贴板文件引用复制与回滚保护（从 index.js 拆出）。
 *
 * macOS 上把「文件本身」写入系统剪贴板（可粘贴进访达/微信/邮件）需要通过 osascript
 * 写入 «class furl»；写入前先完整备份当前剪贴板，若失败或校验未写入则自动恢复。
 */
import { clipboard } from 'electron'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

let copyFileExec = execFile

export function __setCopyFileExec (fn) {
  copyFileExec = typeof fn === 'function' ? fn : execFile
}

export function clipboardBackup () {
  const items = []
  try {
    for (const fmt of clipboard.availableFormats() || []) {
      try { items.push({ fmt, buf: clipboard.readBuffer(fmt) }) } catch {}
    }
  } catch (e) {
    console.error('[downloads] 备份剪贴板失败', String((e && e.message) || e))
  }
  return items
}

export function clipboardRestore (items) {
  if (!Array.isArray(items) || !items.length) return 0
  let ok = 0
  try {
    clipboard.clear()
    for (const it of items) {
      try { clipboard.writeBuffer(it.fmt, it.buf); ok += 1 } catch {}
    }
  } catch (e) {
    console.error('[downloads] 恢复剪贴板失败', String((e && e.message) || e))
  }
  return ok
}

export function clipboardHasFileRef () {
  try {
    const fmts = clipboard.availableFormats() || []
    return fmts.includes('public.file-url') || fmts.includes('NSFilenamesPboardType')
  } catch {
    return false
  }
}

function clipboardInfoHasFurl () {
  return new Promise((resolve) => {
    copyFileExec('/usr/bin/osascript', ['-e', 'clipboard info'], { timeout: 3000 }, (err, stdout) => {
      if (err) { resolve(false); return }
      resolve(String(stdout || '').includes('class furl'))
    })
  })
}

export function copyDownloadFileToClipboard (savePath, onMissing) {
  if (!savePath) return { ok: false, reason: 'missing' }
  let absPath = savePath
  try { absPath = path.resolve(savePath) } catch { absPath = savePath }

  try {
    fs.accessSync(absPath, fs.constants.F_OK)
  } catch {
    try { onMissing && onMissing(absPath) } catch {}
    return { ok: false, reason: 'missing' }
  }
  try {
    fs.accessSync(absPath, fs.constants.R_OK)
  } catch (e) {
    const code = String((e && e.code) || '')
    console.error('[downloads] 复制文件失败：文件不可读', absPath, code)
    return { ok: false, reason: 'unreadable', error: code || 'EACCES' }
  }

  const backup = clipboardBackup()
  return new Promise((resolve) => {
    copyFileExec(
      '/usr/bin/osascript',
      [
        '-e', 'on run argv',
        '-e', 'set the clipboard to (POSIX file (item 1 of argv))',
        '-e', 'end run',
        '--', absPath,
      ],
      { timeout: 3000 },
      async (err, _stdout, stderr) => {
        if (err) {
          const detail = String(stderr || (err && err.message) || err).slice(0, 300)
          console.error('[downloads] 复制文件失败', absPath, detail)
          const restored = clipboardRestore(backup)
          resolve({ ok: false, reason: 'osascript', error: detail, clipboardRestored: restored })
          return
        }
        const wrote = clipboardHasFileRef() || (await clipboardInfoHasFurl())
        if (!wrote) {
          const restored = clipboardRestore(backup)
          const detail = 'osascript 退出码 0，但剪贴板里没有出现文件引用（«class furl»）'
          console.error('[downloads] 复制文件失败', absPath, detail)
          resolve({ ok: false, reason: 'osascript', error: detail, clipboardRestored: restored })
          return
        }
        resolve({ ok: true, path: absPath })
      },
    )
  })
}
