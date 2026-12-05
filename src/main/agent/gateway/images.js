// 图片入参归一：data URL / 本地路径 / {base64} / {path} → Buffer

import fs from 'node:fs'

export async function readImage (img) {
  if (!img) return null
  if (Buffer.isBuffer(img)) return img
  if (typeof img === 'string') {
    if (img.startsWith('data:')) return Buffer.from(img.slice(img.indexOf(',') + 1), 'base64')
    if (fs.existsSync(img)) return fs.readFileSync(img)
    return null
  }
  if (typeof img === 'object') {
    if (img.base64) return Buffer.from(String(img.base64).replace(/^data:[^,]*,/, ''), 'base64')
    const p = img.path || img.file
    if (p && fs.existsSync(p)) return fs.readFileSync(p)
  }
  return null
}
