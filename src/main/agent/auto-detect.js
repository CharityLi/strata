/**
 * 主进程底层 CDP 自动检测：不管 Agent 从哪条通道（网关 / MCP / 直连 debugger / 调试脚本）
 * 对页面发了控制命令，都自动点亮对应容器与页签的「接管中」光效。
 *
 * 约束：
 *   - 零顶层 electron 依赖：app / webContents 通过参数注入，纯 Node 单测可直接 import；
 *   - 地区环境覆写（时区 / Locale / UA / 定位）是浏览器自身的伪装，不算 Agent 控制，必须忽略；
 *   - DevTools 打开时用户自己在调试，不能把 CDP 流量误判成 Agent。
 */
import { currentActor } from './actor.js'

export const REGION_EMULATION_METHODS = new Set([
  'Emulation.setTimezoneOverride',
  'Emulation.setLocaleOverride',
  'Emulation.setUserAgentOverride',
  'Emulation.setGeolocationOverride',
  'Emulation.clearGeolocationOverride',
])

/** 浏览器内部资源保活 / 窗口唤醒 / 监听初始化的 CDP 命令，不算 Agent 控制。 */
export const INTERNAL_BROWSER_CDP_METHODS = new Set([
  'Page.setWebLifecycleState',
  'Page.bringToFront',
  'Page.enable',
  'Network.enable',
])

/**
 * 标记一次浏览器内部 CDP 调用（如 power.js 休眠唤醒/强制出帧、region-profile 地区覆写）：
 * 作用域内的 attach 与 sendCommand 绝不触发 Agent 接管光效。
 * 支持同步与异步回调，可安全嵌套。
 */
export function withInternalDebugger(wc, fn) {
  if (!wc || typeof fn !== 'function') return typeof fn === 'function' ? fn() : undefined
  wc.__fxkInternalCdpDepth = (wc.__fxkInternalCdpDepth || 0) + 1
  wc.__fxkInternalAttachAt = Date.now()
  const release = () => {
    wc.__fxkInternalCdpDepth = Math.max(0, (wc.__fxkInternalCdpDepth || 1) - 1)
  }
  try {
    const res = fn()
    if (res && typeof res.then === 'function') {
      return res.finally(release)
    }
    release()
    return res
  } catch (err) {
    release()
    throw err
  }
}

/** 只有「非地区覆写、非焦点模拟、非浏览器内部保活」的 CDP 命令才算 Agent 控制。 */
export function isAgentControlledCdpMethod(method) {
  const m = String(method || '')
  if (!m) return false
  if (REGION_EMULATION_METHODS.has(m)) return false
  if (INTERNAL_BROWSER_CDP_METHODS.has(m)) return false
  if (m === 'Emulation.setFocusEmulationEnabled') return false
  return true
}

/** 从 manager.tabWc + manager.list() 反查 wc.id 对应的 { containerId, tabId }。 */
function resolveTarget(wc, manager) {
  if (!wc || !manager) return null
  const wcId = wc.id
  let tabId = null
  try {
    if (manager.tabWc instanceof Map) {
      for (const [tid, id] of manager.tabWc) {
        if (id === wcId) { tabId = tid; break }
      }
    }
  } catch {}
  if (!tabId) {
    try { tabId = manager.tabIdOfWebContents?.(wcId) || null } catch { tabId = null }
  }
  if (!tabId) return null
  let containerId = null
  try {
    for (const c of manager.list?.() || []) {
      if ((c.tabs || []).some((t) => t && t.id === tabId)) { containerId = c.id; break }
    }
  } catch {}
  if (!containerId) return null
  return { containerId, tabId }
}

function devToolsOpen(wc) {
  try { return !!wc.isDevToolsOpened?.() } catch { return false }
}

/** 给单个 webContents 挂自动检测（幂等，重复调用不会重复包装 / 重复监听）。 */
export function bindWebContentsAutoDetect(wc, manager) {
  if (!wc || !manager) return false
  let touched = false
  const dbg = wc.debugger

  if (dbg && typeof dbg.sendCommand === 'function' && !wc.__fxkAutoDetectSendWrapped) {
    wc.__fxkAutoDetectSendWrapped = true
    const orig = dbg.sendCommand
    dbg.sendCommand = function autoDetectSendCommand(method, ...rest) {
      try {
        if (
          !(wc.__fxkInternalCdpDepth > 0) &&
          isAgentControlledCdpMethod(method) &&
          !devToolsOpen(wc)
        ) {
          const target = resolveTarget(wc, manager)
          if (target) {
            manager.markAgentActive?.(
              target.containerId,
              target.tabId,
              'cdp:' + method,
              currentActor(),
              String(method || ''),
            )
          }
        }
      } catch {}
      return orig.apply(dbg, [method, ...rest])
    }
    touched = true
  }

  if (dbg && typeof dbg.on === 'function' && !wc.__fxkAutoDetectAttachBound) {
    wc.__fxkAutoDetectAttachBound = true
    dbg.on('attach', () => {
      try {
        if (wc.__fxkInternalCdpDepth > 0) return
        if (wc.__fxkRegionAttachedDebugger || wc.__fxkPowerAttachedDebugger) return
        if (wc.__fxkInternalAttachAt && Date.now() - wc.__fxkInternalAttachAt < 300) return
        if (devToolsOpen(wc)) return
        const target = resolveTarget(wc, manager)
        if (!target) return
        manager.markAgentActive?.(target.containerId, target.tabId, 'cdp:attach', currentActor(), 'debugger')
      } catch {}
    })
    dbg.on('detach', () => {
      try { wc.__fxkPowerAttachedDebugger = false } catch {}
    })
    touched = true
  }

  return touched
}

/** 主进程启动时挂全局钩子：已有 + 之后新建的 webContents 全部生效。 */
export function installDebuggerAutoDetectHook(appMod, webContentsMod, manager) {
  if (appMod && typeof appMod.on === 'function') {
    appMod.on('web-contents-created', (_e, wc) => {
      try { bindWebContentsAutoDetect(wc, manager) } catch {}
    })
  }
  if (webContentsMod && typeof webContentsMod.getAllWebContents === 'function') {
    try {
      for (const wc of webContentsMod.getAllWebContents()) {
        bindWebContentsAutoDetect(wc, manager)
      }
    } catch {}
  }
}
