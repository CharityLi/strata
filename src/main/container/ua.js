import { session } from 'electron'

/**
 * 内核 UA / Client Hints 的唯一来源。
 *
 * 平时保持「自洽优先」：UA 由真实内核版本拼出来，Client Hints 交回 Chromium 自己发。
 * 当用户开启「Google 登录页使用 Firefox 身份」时，仅针对：
 *   1) 主窗口内嵌标签页（独立窗口不适用）；
 *   2) accounts.google.com 域名请求；
 *   3) 从 accounts.google.com 跳转回第三方站点时的第一个主文档请求（一次性 handoff）
 * 临时改写 User-Agent 为 Firefox 并剥离 Chromium 专属的 Sec-CH-UA* 请求头；
 * 其余所有站点与请求一律保持引擎真实身份。
 */

/** 内核 Chromium 版本，例：152.0.7977.130 */
export const CHROME_VERSION = String(process.versions.chrome || '0.0.0.0')
/** 内核主版本号，例：152 —— 与 userAgentData / sec-ch-ua 的 major 必须一致 */
export const CHROME_MAJOR = CHROME_VERSION.split('.')[0]

/** 纯 Chrome UA，不带 Electron/ 标记。 */
export const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/' + CHROME_MAJOR + '.0.0.0 Safari/537.36'

/** 保留旧导出名，避免调用方一次改不完；值已经是运行时内核版本拼出来的。 */
export const DEFAULT_UA = CHROME_UA

export const FIREFOX_UA =
  process.platform === 'win32'
    ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:138.0) Gecko/20100101 Firefox/138.0'
    : process.platform === 'linux'
      ? 'Mozilla/5.0 (X11; Linux x86_64; rv:138.0) Gecko/20100101 Firefox/138.0'
      : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:138.0) Gecko/20100101 Firefox/138.0'

export const FIREFOX_APP_VERSION =
  process.platform === 'win32'
    ? '5.0 (Windows)'
    : process.platform === 'linux'
      ? '5.0 (X11)'
      : '5.0 (Macintosh)'

const GOOGLE_ACCOUNTS_URL_RE = /^https?:\/\/accounts\.google\.com(?:\.[a-z]{2})?(?:[:/?#]|$)/i
const AUTH_HANDOFF_TTL_MS = 120000

export function isGoogleAccountsUrl(url) {
  return GOOGLE_ACCOUNTS_URL_RE.test(String(url || ''))
}

let isGoogleAuthEnabledFn = () => false
let isEmbeddedMainTabWcFn = () => false

/** 注入运行时开关与内嵌标签页判据（在 index.js 启动阶段调用一次，避免循环依赖）。 */
export function setGoogleAuthUaHooks({ isEnabled, isEmbeddedMainTabWc } = {}) {
  if (typeof isEnabled === 'function') isGoogleAuthEnabledFn = isEnabled
  if (typeof isEmbeddedMainTabWc === 'function') isEmbeddedMainTabWcFn = isEmbeddedMainTabWc
}

function applyFirefoxHeaders(headers) {
  const next = { ...(headers || {}) }
  for (const key of Object.keys(next)) {
    const low = key.toLowerCase()
    if (low === 'user-agent' || low.startsWith('sec-ch-ua')) {
      delete next[key]
    }
  }
  next['User-Agent'] = FIREFOX_UA
  return next
}

/**
 * 决策某次 HTTP 请求是否应呈现 Firefox 身份（抽成纯函数便于单测与审计）。
 * handoffMap: Map<wcId, number> 记录该内嵌标签页最近一次访问 accounts.google.com 主文档的时间戳。
 */
export function resolveGoogleAuthRequestHeaders(details, handoffMap, opts = {}) {
  const enabled = opts.enabled ?? isGoogleAuthEnabledFn()
  if (!enabled) return null
  const wcId = details && details.webContentsId
  if (!wcId) return null
  const isEmbedded = opts.isEmbedded ?? isEmbeddedMainTabWcFn(wcId)
  if (!isEmbedded) return null

  const now = opts.now ?? Date.now()
  const url = String(details.url || '')
  const ref = String(details.referrer || '')
  const isMainFrame = details.resourceType === 'mainFrame'

  if (isGoogleAccountsUrl(url)) {
    if (isMainFrame) {
      handoffMap.set(wcId, now)
      if (handoffMap.size > 128) {
        for (const [k, ts] of handoffMap) {
          if (now - ts > AUTH_HANDOFF_TTL_MS) handoffMap.delete(k)
        }
      }
    }
    return applyFirefoxHeaders(details.requestHeaders)
  }

  if (isMainFrame) {
    const lastAt = handoffMap.get(wcId) || 0
    handoffMap.delete(wcId)
    const fromAuth = (lastAt > 0 && now - lastAt <= AUTH_HANDOFF_TTL_MS) || isGoogleAccountsUrl(ref)
    if (fromAuth) {
      return applyFirefoxHeaders(details.requestHeaders)
    }
  }

  return null
}

const configured = new Set()
const authHandoffByWc = new Map()

/**
 * 单独更新某个 partition 的 Accept-Language（不重复挂载 onBeforeSendHeaders 钩子）。
 * 配合 src/main/region-profile.js 使用；同时完整保留 Google 登录页 Firefox 身份钩子。
 */
export function applySessionAcceptLanguages(partition, acceptLanguages, { sessionMod = session } = {}) {
  try {
    const ses = sessionMod.fromPartition(partition)
    const lang = String(acceptLanguages || '').trim()
    if (lang) ses.setUserAgent(CHROME_UA, lang)
    else ses.setUserAgent(CHROME_UA)
    return ses
  } catch (e) {
    console.error('[ua] setUserAgent(acceptLanguages) 失败', e?.message)
    return null
  }
}

/**
 * 给一个 partition 设好基础 UA 并挂载 Google 登录页定向 Firefox 身份钩子（同一 partition 只设一次）。
 */
export function configureSession(partition, opts = {}) {
  const ses = session.fromPartition(partition)
  if (configured.has(partition)) {
    if (opts && Object.prototype.hasOwnProperty.call(opts, 'acceptLanguages')) {
      applySessionAcceptLanguages(partition, opts.acceptLanguages)
    }
    return ses
  }
  try {
    const lang = String(opts?.acceptLanguages || '').trim()
    if (lang) ses.setUserAgent(CHROME_UA, lang)
    else ses.setUserAgent(CHROME_UA)
  } catch (e) {
    console.error('[ua] setUserAgent 失败', e?.message)
  }
  try {
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      try {
        const patched = resolveGoogleAuthRequestHeaders(details, authHandoffByWc)
        if (patched) {
          callback({ requestHeaders: patched })
          return
        }
      } catch {}
      callback({})
    })
  } catch (e) {
    console.error('[ua] onBeforeSendHeaders 挂钩失败', e?.message)
  }
  configured.add(partition)
  return ses
}
