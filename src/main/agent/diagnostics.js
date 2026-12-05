/**
 * 页签级轻量观测（Phase 3A）
 *
 * 纯 Node 模块：不依赖 electron。每个 webContents 最多保留最近 MAX 条记录，
 * 并自动应答 JS 弹窗，避免自动化被 alert/confirm/prompt 永久卡住。
 */

export const MAX = 50

const VALID_POLICIES = new Set(['accept', 'dismiss'])

function stateOf(wc) {
  if (!wc.__fxkDiag) {
    wc.__fxkDiag = {
      console: [],
      network: [],
      dialogs: [],
      errors: [],
      dialogPolicy: 'dismiss',
      attached: false,
    }
  }
  return wc.__fxkDiag
}

function pushRing(list, item) {
  list.push(item)
  if (list.length > MAX) list.splice(0, list.length - MAX)
}

function normalizePolicy(policy) {
  return VALID_POLICIES.has(policy) ? policy : 'dismiss'
}

function consoleEntry(args) {
  // Electron 旧签名：(event, level, message, line, sourceId)
  // 新签名：(event, details)
  const [, a, b, c, d] = args
  if (a && typeof a === 'object') {
    return {
      level: a.level,
      message: String(a.message ?? ''),
      line: a.lineNumber ?? a.line ?? 0,
      sourceId: a.sourceId ?? '',
      at: Date.now(),
    }
  }
  return {
    level: a,
    message: String(b ?? ''),
    line: c ?? 0,
    sourceId: d ?? '',
    at: Date.now(),
  }
}

function pickPolicy(wc, state) {
  return normalizePolicy(wc.__fxkDialogPolicy || state.dialogPolicy)
}

/**
 * 绑定页签观测。幂等：重复调用不会重复挂监听，只更新弹窗策略。
 * @param {object} wc webContents（需具备 on；debugger 可选）
 * @param {{dialogPolicy?: 'accept'|'dismiss'}} opts
 */
export function attachDiagnostics(wc, { dialogPolicy = 'dismiss' } = {}) {
  if (!wc || typeof wc !== 'object') return null
  const state = stateOf(wc)
  const policy = normalizePolicy(dialogPolicy)
  state.dialogPolicy = policy
  wc.__fxkDialogPolicy = policy

  if (state.attached) return state
  state.attached = true

  if (typeof wc.on === 'function') {
    wc.on('console-message', (...args) => {
      pushRing(state.console, consoleEntry(args))
    })

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      pushRing(state.errors, {
        type: 'did-fail-load',
        errorCode,
        errorDescription: String(errorDescription ?? ''),
        url: String(validatedURL ?? ''),
        isMainFrame: isMainFrame !== false,
        at: Date.now(),
      })
    })

    wc.on('render-process-gone', (_event, details = {}) => {
      pushRing(state.errors, {
        type: 'render-process-gone',
        reason: details.reason || '',
        exitCode: details.exitCode ?? null,
        at: Date.now(),
      })
    })
  }

  if (wc.debugger && typeof wc.debugger.on === 'function') {
    wc.debugger.on('message', (event, method, params) => {
      // 兼容 (method, params) 形式的轻量 mock
      if (typeof event === 'string' && method && typeof method === 'object') {
        params = method
        method = event
      }
      if (typeof method !== 'string') return
      const p = params || {}

      if (method === 'Page.javascriptDialogOpening') {
        pushRing(state.dialogs, {
          type: p.type || '',
          message: String(p.message ?? ''),
          url: String(p.url ?? ''),
          defaultPrompt: String(p.defaultPrompt ?? ''),
          at: Date.now(),
        })
        const accept = pickPolicy(wc, state) === 'accept'
        try {
          const r = wc.debugger.sendCommand('Page.handleJavaScriptDialog', { accept })
          if (r && typeof r.catch === 'function') r.catch(() => {})
        } catch {}
        return
      }

      if (method === 'Network.loadingFailed') {
        pushRing(state.network, {
          type: 'loadingFailed',
          requestId: p.requestId || '',
          errorText: String(p.errorText ?? ''),
          canceled: !!p.canceled,
          at: Date.now(),
        })
        return
      }

      if (method === 'Network.responseReceived') {
        const status = Number(p.response?.status || 0)
        if (status >= 400) {
          pushRing(state.network, {
            type: 'response',
            url: String(p.response?.url ?? ''),
            status,
            statusText: String(p.response?.statusText ?? ''),
            mimeType: String(p.response?.mimeType ?? ''),
            at: Date.now(),
          })
        }
      }
    })
  }

  return state
}

/** 修改弹窗策略；返回生效后的策略。 */
export function setDialogPolicy(wc, policy) {
  const next = normalizePolicy(policy)
  if (wc && typeof wc === 'object') {
    const state = stateOf(wc)
    state.dialogPolicy = next
    wc.__fxkDialogPolicy = next
  }
  return next
}

/** 读取观测数据；clear=true 时读取后清空（保留策略与监听）。 */
export function getDiagnostics(wc, { clear = false } = {}) {
  const state = wc && typeof wc === 'object' ? stateOf(wc) : {
    console: [], network: [], dialogs: [], errors: [], dialogPolicy: 'dismiss',
  }
  const out = {
    console: state.console.slice(),
    network: state.network.slice(),
    dialogs: state.dialogs.slice(),
    errors: state.errors.slice(),
    dialogPolicy: state.dialogPolicy,
  }
  if (clear) {
    state.console.length = 0
    state.network.length = 0
    state.dialogs.length = 0
    state.errors.length = 0
  }
  return out
}
