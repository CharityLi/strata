/**
 * 容器级地区环境（原生语言 / 时区 / 地理定位）执行层。
 *
 * 全部走 Electron / Chromium 原生能力，不注入页面 JS 原型篡改补丁：
 *   1. HTTP Accept-Language：session.setUserAgent(CHROME_UA, acceptLanguages)（会话级，无需 debugger）
 *   2. 时区（Intl / Date）：CDP Emulation.setTimezoneOverride
 *   3. ICU Locale（Intl.* / toLocaleString）：CDP Emulation.setLocaleOverride
 *   4. navigator.language(s)：CDP Emulation.setUserAgentOverride({ userAgent: '', acceptLanguage })
 *   5. 地理位置（navigator.geolocation）：CDP Emulation.setGeolocationOverride
 *
 * 关键避坑（2026-12-03 实测验证）：
 *   - Google 登录页（accounts.google.com）的 BotGuard 会检测处于挂载状态的 CDP debugger
 *     （wc.debugger.attach('1.3')），直接拦截并跳 /v3/signin/rejected?rrk=46（「此浏览器或应用可能不安全」）。
 *   - 因此进入 Google 登录页时自动暂离 CDP debugger（但会话级 Accept-Language 仍保持 en-US），
 *     登录完成跳离 accounts.google.com 后立即自动恢复完整地区 CDP 覆写。
 *
 * 其余设计细节：
 *   - 零顶层 electron 依赖（通过参数注入），便于在纯 Node 环境下直接做单元测试；
 *   - 默认容器（region === ''）绝不主动 attach debugger，零额外开销；
 *   - 若用户打开 DevTools 导致 debugger 被接管，关闭 DevTools 后自动重挂地区预设；
 *   - 保留「Google 登录页使用 Firefox 身份」独立开关不受影响。
 */

import { getRegionProfile, normalizeRegionProfileId } from '../shared/region-profiles.js'
import { withInternalDebugger } from './agent/auto-detect.js'

const sessionRegionMap = new WeakMap()
const partitionRegionMap = new Map()
const wcBoundSet = new WeakSet()

const GOOGLE_AUTH_CDP_BYPASS_RE = /^https?:\/\/accounts\.(?:google|youtube)\.[a-z.]+(?:[:/?#]|$)/i

/** Google 登录/认证页必须避让 CDP debugger，否则 BotGuard 会直接判 rrk=46 不安全浏览器。 */
export function isGoogleAuthCdpBypassUrl(url) {
  return GOOGLE_AUTH_CDP_BYPASS_RE.test(String(url || ''))
}

/** 解析宿主系统默认 Accept-Language（容器切回「默认」时用于恢复，避免残留在 en-US）。 */
export function resolveDefaultAcceptLanguages(appMod) {
  try {
    if (appMod && typeof appMod.getPreferredSystemLanguages === 'function') {
      const langs = appMod.getPreferredSystemLanguages()
      if (Array.isArray(langs) && langs.length) {
        return langs.map((s) => String(s || '').trim()).filter(Boolean).join(',')
      }
    }
    if (appMod && typeof appMod.getLocale === 'function') {
      const loc = String(appMod.getLocale() || '').trim()
      if (loc) return loc
    }
  } catch {}
  return ''
}

export function getRegionIdForSession(ses) {
  if (!ses) return ''
  return sessionRegionMap.get(ses) || ''
}

export function getRegionIdForPartition(partition) {
  if (!partition) return ''
  return partitionRegionMap.get(String(partition)) || ''
}

async function sendCdp(wc, method, params = {}) {
  return await withInternalDebugger(wc, async () => {
    try {
      return await wc.debugger.sendCommand(method, params)
    } catch (e) {
      return { __error: String(e?.message || e) }
    }
  })
}

/** 仅当本模块曾为地区覆写挂过 debugger 时才主动 detach（不误伤用户或 Agent 手动用途）。 */
export function detachRegionDebugger(wc) {
  if (!wc || typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return false
  const dbg = wc.debugger
  if (!dbg || !wc.__fxkRegionAttachedDebugger) return false
  try {
    if (dbg.isAttached?.()) dbg.detach()
  } catch {}
  wc.__fxkRegionAttachedDebugger = false
  wc.__fxkRegionId = ''
  return true
}

/**
 * 对单个 webContents 应用或清除地区 CDP 覆写（幂等）。
 * 默认容器从未设过覆写时直接跳过，不触发 debugger.attach；
 * 目标为 Google 登录页时自动暂离 CDP（保留 session 级 Accept-Language）。
 */
export async function applyRegionToWebContents(wc, regionIdOrProfile, { force = false, url } = {}) {
  if (!wc) return { ok: false, reason: 'no-wc' }
  if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return { ok: false, reason: 'destroyed' }

  const profile = typeof regionIdOrProfile === 'object' && regionIdOrProfile && regionIdOrProfile.id
    ? regionIdOrProfile
    : getRegionProfile(regionIdOrProfile)
  const targetId = profile ? profile.id : ''
  const prevId = wc.__fxkRegionId || ''

  const currentUrl = url != null ? String(url) : (typeof wc.getURL === 'function' ? String(wc.getURL() || '') : '')
  if (isGoogleAuthCdpBypassUrl(currentUrl)) {
    detachRegionDebugger(wc)
    return { ok: true, bypassed: 'google-auth', region: targetId }
  }

  // 从未启用过地区覆写的默认容器：直接跳过，避免无谓 attach debugger
  if (!targetId && !prevId) return { ok: true, skipped: true, region: '' }

  // 若 DevTools 正开着，不抢 debugger；等 devtools-closed 再自动补挂
  try {
    if (typeof wc.isDevToolsOpened === 'function' && wc.isDevToolsOpened()) {
      wc.__fxkRegionPending = targetId
      return { ok: false, reason: 'devtools-open', region: targetId }
    }
  } catch {}

  const dbg = wc.debugger
  if (!dbg) return { ok: false, reason: 'no-debugger' }

  // 已套用相同预设且 debugger 仍在挂载状态 → 幂等跳过
  if (!force && prevId === targetId && dbg.isAttached?.()) {
    return { ok: true, cached: true, region: targetId }
  }

  try {
    withInternalDebugger(wc, () => {
      if (!dbg.isAttached?.()) {
        wc.__fxkRegionAttachedDebugger = true
        try {
          dbg.attach('1.3')
        } catch (err) {
          wc.__fxkRegionAttachedDebugger = false
          throw err
        }
      }
    })
  } catch (e) {
    console.warn('[region] debugger.attach 失败', e?.message)
    return { ok: false, reason: String(e?.message || e) }
  }

  if (profile) {
    await sendCdp(wc, 'Emulation.setTimezoneOverride', { timezoneId: profile.timezone })
    const locRes = await sendCdp(wc, 'Emulation.setLocaleOverride', { locale: profile.locale })
    if (locRes && locRes.__error && /already in effect/i.test(locRes.__error)) {
      await sendCdp(wc, 'Emulation.setLocaleOverride', { locale: '' })
      await sendCdp(wc, 'Emulation.setLocaleOverride', { locale: profile.locale })
    }
    // 同步 Blink 引擎层的 navigator.language / navigator.languages（传空 userAgent 保留原生 UA 与 Client Hints）
    await sendCdp(wc, 'Emulation.setUserAgentOverride', {
      userAgent: '',
      acceptLanguage: profile.acceptLanguages,
    })
    if (profile.geolocation) {
      await sendCdp(wc, 'Emulation.setGeolocationOverride', {
        latitude: profile.geolocation.latitude,
        longitude: profile.geolocation.longitude,
        accuracy: profile.geolocation.accuracy ?? 100,
      })
    }
    wc.__fxkRegionId = profile.id
    wc.__fxkRegionPending = null
    return { ok: true, region: profile.id }
  }

  // 清除回系统默认
  await sendCdp(wc, 'Emulation.setTimezoneOverride', { timezoneId: '' })
  await sendCdp(wc, 'Emulation.setLocaleOverride', { locale: '' })
  await sendCdp(wc, 'Emulation.setUserAgentOverride', { userAgent: '', acceptLanguage: '' })
  await sendCdp(wc, 'Emulation.clearGeolocationOverride', {})
  wc.__fxkRegionId = ''
  wc.__fxkRegionPending = null
  return { ok: true, region: '' }
}

/** 绑定 webContents 生命周期：Google 登录页自动暂离 CDP、跳离或 DevTools 关闭后自动恢复地区覆写。 */
export function bindWebContentsRegionHooks(wc) {
  if (!wc || wcBoundSet.has(wc)) return
  wcBoundSet.add(wc)

  const syncForUrl = (nextUrl, force = false) => {
    try {
      if (wc.isDestroyed?.()) return
      if (isGoogleAuthCdpBypassUrl(nextUrl)) {
        detachRegionDebugger(wc)
        return
      }
      const id = getRegionIdForSession(wc.session)
      if (!id && !wc.__fxkRegionId) return
      if (force || !wc.debugger?.isAttached?.() || wc.__fxkRegionId !== id) {
        void applyRegionToWebContents(wc, id, { force: true, url: nextUrl })
      }
    } catch {}
  }

  try {
    wc.on?.('will-navigate', (_e, nextUrl) => {
      if (isGoogleAuthCdpBypassUrl(nextUrl)) detachRegionDebugger(wc)
    })
  } catch {}
  try {
    wc.on?.('did-start-navigation', (_e, nextUrl, isInPlace, isMainFrame) => {
      if (!isMainFrame || isInPlace) return
      syncForUrl(nextUrl, false)
    })
  } catch {}
  try {
    wc.on?.('devtools-closed', () => {
      const curUrl = typeof wc.getURL === 'function' ? wc.getURL() : ''
      syncForUrl(curUrl, true)
    })
  } catch {}
}

/**
 * 为某个容器 partition 登记并立即应用地区预设：
 *   - 同步更新 session 的 Accept-Language；
 *   - 对该 session 下所有已存活的 webContents 立即执行 CDP 覆写（或清除）。
 */
export function applySessionRegion(
  partition,
  rawRegion,
  {
    sessionMod,
    webContentsMod,
    appMod,
    applyAcceptLanguages,
  } = {},
) {
  const part = String(partition || '').trim()
  if (!part || !sessionMod) return null
  const regionId = normalizeRegionProfileId(rawRegion)
  const profile = getRegionProfile(regionId)

  partitionRegionMap.set(part, regionId)

  let ses = null
  try {
    ses = sessionMod.fromPartition(part)
    if (ses) sessionRegionMap.set(ses, regionId)
  } catch (e) {
    console.error('[region] fromPartition 失败', part, e?.message)
    return null
  }

  // 同步更新 HTTP Accept-Language（会话级，无需 CDP，Google 登录页同样生效）
  const acceptLang = profile ? profile.acceptLanguages : resolveDefaultAcceptLanguages(appMod)
  if (typeof applyAcceptLanguages === 'function') {
    applyAcceptLanguages(part, acceptLang, { sessionMod })
  }

  // 立即同步到该容器已打开的所有 webContents
  try {
    if (webContentsMod && typeof webContentsMod.getAllWebContents === 'function') {
      for (const wc of webContentsMod.getAllWebContents()) {
        if (!wc || wc.isDestroyed?.() || wc.session !== ses) continue
        bindWebContentsRegionHooks(wc)
        void applyRegionToWebContents(wc, profile, { force: true })
      }
    }
  } catch (e) {
    console.error('[region] 同步已有 webContents 失败', e?.message)
  }

  return profile
}

/**
 * 主进程启动时挂载全局钩子：
 * 新建 webContents 先绑定导航钩子，等 did-start-navigation 确认非 Google 登录页再挂 CDP，
 * 避免新建标签页直接进 accounts.google.com 时被提前挂上 debugger 触发 rrk=46。
 */
export function installRegionProfileHook(appMod, webContentsMod) {
  if (appMod && typeof appMod.on === 'function') {
    appMod.on('web-contents-created', (_e, wc) => {
      try {
        bindWebContentsRegionHooks(wc)
        const regionId = getRegionIdForSession(wc?.session)
        const curUrl = typeof wc?.getURL === 'function' ? String(wc.getURL() || '') : ''
        // 仅当已有明确非空且非 Google 登录页 URL 时立即套用；空白新建交由 did-start-navigation 触发
        if (regionId && curUrl && !isGoogleAuthCdpBypassUrl(curUrl)) {
          void applyRegionToWebContents(wc, regionId, { url: curUrl })
        }
      } catch {}
    })
  }
  if (webContentsMod && typeof webContentsMod.getAllWebContents === 'function') {
    try {
      for (const wc of webContentsMod.getAllWebContents()) {
        bindWebContentsRegionHooks(wc)
        const regionId = getRegionIdForSession(wc?.session)
        if (regionId) void applyRegionToWebContents(wc, regionId)
      }
    } catch {}
  }
}
