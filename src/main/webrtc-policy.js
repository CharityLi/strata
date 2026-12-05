/**
 * WebRTC 泄露封堵 —— Chromium 原生内核级策略（webContents.setWebRTCIPHandlingPolicy）。
 *
 * 与 Edge 的「WebRTC Control」扩展底层调用的 chrome.privacy.network.webRTCIPHandlingPolicy
 * 完全一致，默认设为 `disable_non_proxied_udp`：
 *   - 主文档与所有跨域/同源 iframe 一并封死，不泄露局域网 IP（192.168.x / 100.x.x / IPv6）与非代理 UDP 公网 srflx；
 *   - 不破坏页面 `RTCPeerConnection` 对象、不注入可被反爬识别的 JS 假类；
 *   - 通过 `app.on('web-contents-created')` 覆盖所有标签页、弹窗、Glance 预览与独立窗口。
 *
 * 历史踩坑记录（勿再踩）：
 *   - 2.1.4 误查了 `session.setWebRTCIPHandlingPolicy`（为 undefined）而退回页面级 JS 覆写；
 *     Electron 44.7.0 真实 API 挂在 `webContents.setWebRTCIPHandlingPolicy` 上（已实测 ICE 候选为 []）。
 *
 * 临时放宽：启动前设 `FXK_WEBRTC=default`（或 `FXK_WEBRTC=default_public_interface_only`）。
 */

export const WEBRTC_POLICY_SAFE = 'disable_non_proxied_udp'
export const WEBRTC_POLICY_PUBLIC_ONLY = 'default_public_interface_only'
export const WEBRTC_POLICY_DEFAULT = 'default'

// 兼容旧导出名
export const WEBRTC_MODE_BLOCK = WEBRTC_POLICY_SAFE
export const WEBRTC_MODE_ALLOW = WEBRTC_POLICY_DEFAULT

const ALLOWED_POLICIES = new Set([
  WEBRTC_POLICY_SAFE,
  WEBRTC_POLICY_PUBLIC_ONLY,
  WEBRTC_POLICY_DEFAULT,
])

/** 当前策略：默认 disable_non_proxied_udp；仅接受白名单环境变量值。 */
export function resolveWebRtcMode(env = process.env) {
  const raw = String(env.FXK_WEBRTC || '').trim().toLowerCase()
  if (ALLOWED_POLICIES.has(raw)) return raw
  return WEBRTC_POLICY_SAFE
}

/** 对单个 webContents 应用内核级 WebRTC IP 策略。 */
export function applyWebRtcPolicy(wc, env = process.env) {
  if (!wc || typeof wc.setWebRTCIPHandlingPolicy !== 'function') return null
  if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return null
  const policy = resolveWebRtcMode(env)
  try {
    wc.setWebRTCIPHandlingPolicy(policy)
    return policy
  } catch (e) {
    console.error('[webrtc] setWebRTCIPHandlingPolicy 失败', e?.message)
    return null
  }
}

/** 在主进程挂载全局钩子，确保所有已有及新建 webContents 自动套用策略。 */
export function installWebRtcPolicyHook(appMod, webContentsMod, env = process.env) {
  if (appMod && typeof appMod.on === 'function') {
    appMod.on('web-contents-created', (_e, wc) => {
      applyWebRtcPolicy(wc, env)
    })
  }
  if (webContentsMod && typeof webContentsMod.getAllWebContents === 'function') {
    try {
      for (const wc of webContentsMod.getAllWebContents()) {
        applyWebRtcPolicy(wc, env)
      }
    } catch {}
  }
  return resolveWebRtcMode(env)
}
