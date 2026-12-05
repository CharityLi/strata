// 壳窗口 IPC 来源校验（t106/D09 首次引入，t133 抽成独立模块复用）。
//
// 为什么单独成文件：src/main/index.js 已经 import 了 ipc/userscript-ipc.js（index.js 顶部），
// 若 userscript-ipc.js 反过来 import index.js，就形成 ESM 循环依赖 —— 模块求值顺序不定，
// 判据函数在对方模块里可能是 undefined，表现为「运行时才炸、还只在某些启动路径炸」。
// 抽成不依赖任何业务模块的小文件是唯一干净解；判据与日志文案以本文件为唯一实现，
// 禁止各 IPC 模块再复制一份（复制出来的两份以后必然漂移）。
import { BrowserWindow } from 'electron'

/**
 * 本应用「壳窗口」判定（t106 / D09）—— 只认加载 renderer-v2/index.html 的 BrowserWindow 的 webContents。
 *
 * 为什么不能只判「是不是某个 BrowserWindow 的 webContents」：侧栏（sidebar.html）、新标签页
 * （newtab.html）同样是 BrowserWindow，但它们不是壳，没有理由凭一个 tabId 去停/查任意页签的视图，
 * 更没有理由让它们读用户脚本清单、装脚本、改开关。
 * 为什么还必须判 URL：独立窗口（detached）走的是**同一个** index.html（带 ?detached=<cid> 查询串），
 * 必须放行；浮层页与页签视图是 WebContentsView 的 wc，连 BrowserWindow 都不是，自然被第一条挡住。
 *
 * 只返回布尔、绝不抛：IPC 里抛异常等于把「拒绝」变成崩溃，而这里要的恰恰是可预期的拒绝。
 */
export const SHELL_ENTRY_RE = /(^|\/)index\.html(?:[?#]|$)/i
export function isShellSender (wc) {
  if (!wc || wc.isDestroyed()) return false
  let url = ''
  try { url = String(wc.getURL() || '') } catch { return false }
  if (!SHELL_ENTRY_RE.test(url)) return false
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue
      if (win.webContents === wc) return true
    }
  } catch { /* 枚举窗口失败按「不是壳」处理，宁可拒绝 */ }
  return false
}

/**
 * 拒绝一次非壳来源的 IPC，并留一行可观测日志（D09：拒绝必须是事实，不能静默丢弃 ——
 * 静默会让「面板按钮点了没反应」这种问题再也没法从日志里定位到来源）。
 * 形如：`[ipc] 拒绝 fxk:views:stop：来源不是壳窗口（wc=12 url=file://.../sidebar.html）`
 */
export function rejectNonShellIpc (channel, e) {
  let wid = 0, url = ''
  try {
    const wc = e && e.sender
    if (wc) { wid = wc.id; url = String(wc.getURL() || '') }
  } catch { /* 取不到就按空处理，不影响「拒绝」这件事本身 */ }
  console.warn('[ipc] 拒绝 ' + channel + '：来源不是壳窗口（wc=' + wid + ' url=' + (url || '<empty>') + '）')
}

/**
 * 一步到位的守卫：是壳就返回 true；不是壳就打日志并返回 false。
 * 调用点统一写成 `if (!guardShell('fxk:us:list', e)) return []`，
 * 拒绝时的返回值由调用点给（每条通道的「空结果」形状不同，这里不能替它决定）。
 */
export function guardShell (channel, e) {
  if (isShellSender(e && e.sender)) return true
  rejectNonShellIpc(channel, e)
  return false
}
