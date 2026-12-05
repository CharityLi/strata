// 网关零散工具：唤醒冻结页签、文件名清洗

import fs from 'node:fs'
import path from 'node:path'

export function wakeTab(manager, tabId) {
  const pm = manager?.power
  if (!pm || !tabId) return
  pm.thaw(tabId, { force: true })
  setTimeout(() => pm.refresh(tabId), 120)
}

export function safeFileName (s) {
  return String(s || '操作手册').replace(/[\\/:*?"<>|\n\r]+/g, '_').slice(0, 60) || '操作手册'
}
