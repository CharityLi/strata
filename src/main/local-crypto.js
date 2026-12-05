import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { app } from 'electron'

// 本地凭据加密（2026-11-05 鱼仔要求：不再每次调用系统钥匙串 / safeStorage）
//
// 为什么不用 safeStorage：它把密钥存在 登录钥匙串 的 "FXK MultiContainer Safe Storage" 项里，
// 而钥匙串 ACL 绑定 app 的代码签名（CDHash）。每重建一次 app，签名就变一次，
// 于是每次读密码/开发者证书都会弹「想要访问你的钥匙串中的密钥」，还要输登录密码。
//
// 现在的做法：密钥放 <userData>/device.key（32 字节随机，0600），AES-256-GCM 加密，
// 密文格式 l1:<base64(iv[12] | tag[16] | ciphertext)>。
// 安全边界：与本机当前用户绑定（文件权限 0600），不依赖系统钥匙串，重装/重建都不弹窗。
const ALGO = 'aes-256-gcm'
const IV_LEN = 12
const TAG_LEN = 16

let cache = null

function keyPath() {
  try { return path.join(app.getPath('userData'), 'device.key') } catch { return path.join(process.cwd(), 'device.key') }
}

function key() {
  if (cache) return cache
  const file = keyPath()
  try {
    const buf = fs.readFileSync(file)
    if (buf.length === 32) { cache = buf; return buf }
  } catch { /* 首次运行 */ }
  const buf = crypto.randomBytes(32)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, buf, { mode: 0o600 })
    try { fs.chmodSync(file, 0o600) } catch {}
  } catch (e) { console.error('[crypto] 写密钥失败', e?.message) }
  cache = buf
  return buf
}

/** 加密成 l1: 格式；空值返回空串 */
export function seal(plain) {
  if (plain === undefined || plain === null || plain === '') return ''
  try {
    const iv = crypto.randomBytes(IV_LEN)
    const c = crypto.createCipheriv(ALGO, key(), iv)
    const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()])
    return 'l1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')
  } catch (e) {
    console.error('[crypto] seal', e?.message)
    return 'plain:' + Buffer.from(String(plain), 'utf8').toString('base64')
  }
}

/** 解密 l1: 格式；不是 l1: 或解密失败返回空串 */
export function open(blob) {
  if (!blob || typeof blob !== 'string' || !blob.startsWith('l1:')) return ''
  try {
    const raw = Buffer.from(blob.slice(3), 'base64')
    if (raw.length < IV_LEN + TAG_LEN) return ''
    const iv = raw.subarray(0, IV_LEN)
    const tag = raw.subarray(IV_LEN, IV_LEN + TAG_LEN)
    const ct = raw.subarray(IV_LEN + TAG_LEN)
    const d = crypto.createDecipheriv(ALGO, key(), iv)
    d.setAuthTag(tag)
    return Buffer.concat([d.update(ct), d.final()]).toString('utf8')
  } catch (e) {
    console.error('[crypto] open', e?.message)
    return ''
  }
}

export function isLocal(blob) { return typeof blob === 'string' && blob.startsWith('l1:') }
