import { safeStorage } from 'electron'
import { seal, open as openLocal, isLocal } from '../local-crypto.js'

// 证书加密：本地 AES-256-GCM（密钥在 <userData>/device.key），不再走系统钥匙串。
// safeStorage 只保留在 decStr 的旧格式分支里做一次性迁移。
export function encStr(s) {
  if (!s) return ''
  return seal(s)
}

export function decStr(v) {
  if (!v) return ''
  if (isLocal(v)) return openLocal(v)
  if (v.startsWith('plain:')) return Buffer.from(v.slice(6), 'base64').toString('utf8')
  // 旧格式（safeStorage 密文）不在这里解密：decryptString 是同步调用，钥匙串未授权时会
  // 弹窗并阻塞主线程。只在用户主动点「迁移钥匙串旧凭据…」时由 migrateSecrets() 处理。
  return ''
}

/** 旧 safeStorage 密文 → 明文（仅在手动迁移时调用，可能触发一次钥匙串授权） */
export function decLegacy(v) {
  if (!v || v.startsWith('l1:') || v.startsWith('plain:')) return ''
  try { return safeStorage.decryptString(Buffer.from(v, 'base64')) } catch (e) { console.error('[cert] 旧密文解密失败', e?.message); return '' }
}
