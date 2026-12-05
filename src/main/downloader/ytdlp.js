'use strict'
/**
 * yt-dlp 封装：视频站（YouTube / B站 / 抖音 / 小红书 等）的下载走它，其它直链走自研 http 引擎。
 *
 * 为什么不用 npm 的 ytdl-core：那些库只覆盖 YouTube，B站/抖音要自己逆向签名，
 * 而 yt-dlp 每周都在跟进站点改版。它是 36MB 的 Mach-O 单文件，不依赖 Python，
 * 第一次用到时从 GitHub 最新 release 下到用户数据目录，之后离线可用。
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { app } from 'electron'
import { downloadFile } from './http-engine.js'

// 各平台的官方单文件构建（Windows 是 .exe，必须下对应平台的那个，否则存成 exe 也跑不起来）
const RELEASE_ASSET = process.platform === 'win32'
  ? 'yt-dlp.exe'
  : process.platform === 'darwin' ? 'yt-dlp_macos' : 'yt-dlp'
const RELEASE_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/' + RELEASE_ASSET

/** 需要 yt-dlp 才能下的站点（普通直链别走它，启动一次要几百毫秒） */
const MEDIA_HOST_RE = /(^|\.)(youtube\.com|youtu\.be|bilibili\.com|b23\.tv|douyin\.com|iesdouyin\.com|kuaishou\.com|xiaohongshu\.com|xhslink\.com|weibo\.com|twitter\.com|x\.com|instagram\.com|tiktok\.com|vimeo\.com|dailymotion\.com|twitch\.tv|pornhub\.com|91porn\.com|missav\.com|hanime\.tv)$/i

export function looksLikeMedia(url) {
  try {
    const u = new URL(url)
    if (MEDIA_HOST_RE.test(u.hostname)) return true
    // m3u8 / m3u 播放列表：浏览器打开只会下成一个 2KB 的文本，必须交给 yt-dlp 拼
    if (/\.m3u8?(\?|$)/i.test(u.pathname + u.search)) return true
    return false
  } catch { return false }
}

export function binDir() {
  return path.join(app.getPath('userData'), 'bin')
}

export function ytdlpPath() {
  return path.join(binDir(), process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')
}

/** ffmpeg 只在合并音视频时需要；找不到就让 yt-dlp 自己挑（可能只有单文件格式） */
export function ffmpegDir() {
  const cands = [
    path.join(binDir(), 'ffmpeg.exe'),
    path.join(binDir(), 'ffmpeg'),
  ]
  // 开发机上的 Homebrew / ~/.local 路径只对 macOS 有意义
  if (process.platform === 'darwin') {
    cands.push(path.join(os.homedir(), '.local/bin/ffmpeg'), '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg')
  }
  for (const c of cands) { try { if (fs.existsSync(c)) return path.dirname(c) } catch {} }
  // Windows 上顺带认 PATH 里的 ffmpeg（用户自己装过的话就不用往 bin 里再放一份）
  if (process.platform === 'win32') {
    for (const p of String(process.env.PATH || '').split(path.delimiter)) {
      if (!p) continue
      try { if (fs.existsSync(path.join(p, 'ffmpeg.exe'))) return p } catch {}
    }
  }
  return ''
}

let ensuring = null

/** 确保二进制存在；第一次会下载 36MB。并发调用共享同一个 Promise。 */
export async function ensureYtDlp({ log = () => {}, onProgress } = {}) {
  const p = ytdlpPath()
  try {
    const st = await fsp.stat(p)
    if (st.size > 1024 * 1024) return p
  } catch {}
  if (ensuring) return ensuring
  ensuring = (async () => {
    await fsp.mkdir(binDir(), { recursive: true })
    log('[dl] fetching yt-dlp ->', p)
    const tmp = p + '.part'
    await downloadFile({
      url: RELEASE_URL,
      dest: tmp,
      concurrency: 6,
      onProgress: (x) => onProgress && onProgress(x),
    })
    await fsp.rename(tmp, p)
    await fsp.chmod(p, 0o755)
    log('[dl] yt-dlp ready', (await fsp.stat(p)).size)
    return p
  })().finally(() => { ensuring = null })
  return ensuring
}

/**
 * 跑一次 yt-dlp 下载。
 * 进度行用 --progress-template 固定成 "dl <已下> <总长> <速度>"，比解析人类可读文本稳。
 */
export function runYtDlp({ url, dir, signal, onProgress = () => {}, onFile = () => {}, log = () => {} }) {
  return new Promise(async (resolve, reject) => {
    const bin = await ensureYtDlp({ log }).catch(reject)
    if (!bin) return
    const out = path.join(dir, '%(title).120B.%(ext)s')
    const args = [
      '--no-playlist',
      '--newline',
      '--no-warnings',
      '--restrict-filenames',
      '-P', dir,
      '-o', out,
      '--print', 'after_move:filepath',
      '--progress-template', 'dl %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.speed)s',
      url,
    ]
    const ff = ffmpegDir()
    if (ff) args.unshift('--ffmpeg-location', ff)
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let bytes = 0
    let file = ''
    let errBuf = ''
    const onAbort = () => { try { child.kill('SIGTERM') } catch {} }
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    const handleLine = (line) => {
      if (!line) return
      if (line.startsWith('dl ')) {
        const [, a, b, c] = line.split(/\s+/)
        const received = Number(a) || 0
        const total = Number(b) || 0
        const speed = Number(c) || 0
        if (received) bytes = received
        onProgress({ received, total, speed })
        return
      }
      if (line.includes('[download] Destination:') || line.includes('[Merger]') || line.includes('[ExtractAudio]')) {
        const m = /Destination:\s*(.+)$/.exec(line)
        if (m) { file = m[1].trim(); onFile(file) }
        return
      }
      if (/^\//.test(line) || /^[A-Za-z]:\\/.test(line)) {
        // after_move:filepath 打印出来的最终路径
        file = line.trim()
        onFile(file)
        try { bytes = fs.statSync(file).size } catch {}
        return
      }
      if (/^\[download\]/.test(line)) {
        // 兜底解析 "45.2% of 12.34MiB at 1.23MiB/s"
        const m = /(\d+\.\d+)% of\s+~?\s*([\d.]+)(\w+)(?:\s+at\s+([\d.]+)(\w+)\/s)?/.exec(line)
        if (m) {
          const unit = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 }[m[3]] || 1
          const total = Math.round(Number(m[2]) * unit)
          const pct = Number(m[1]) / 100
          const su = m[5] ? ({ B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 }[m[5]] || 1) : 0
          onProgress({ received: Math.round(total * pct), total, speed: m[4] ? Math.round(Number(m[4]) * su) : 0 })
        }
      }
    }
    const mkLineReader = (stream) => {
      let buf = ''
      stream.on('data', (chunk) => {
        buf += chunk.toString()
        const parts = buf.split(/\r?\n/)
        buf = parts.pop() || ''
        parts.forEach(handleLine)
      })
      stream.on('end', () => { if (buf) handleLine(buf) })
    }
    mkLineReader(child.stdout)
    child.stderr.on('data', (c) => { errBuf = (errBuf + c.toString()).slice(-4000) })
    child.on('error', reject)
    child.on('close', (code) => {
      if (signal && signal.aborted) return reject(new Error('已取消'))
      if (code === 0) return resolve({ file, bytes })
      const tail = errBuf.trim().split(/\r?\n/).slice(-3).join(' / ')
      reject(new Error('yt-dlp 退出码 ' + code + (tail ? '：' + tail : '')))
    })
  })
}
