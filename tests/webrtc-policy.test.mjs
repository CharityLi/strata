import test from 'node:test'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {
  WEBRTC_POLICY_SAFE,
  WEBRTC_POLICY_PUBLIC_ONLY,
  WEBRTC_POLICY_DEFAULT,
  WEBRTC_MODE_BLOCK,
  WEBRTC_MODE_ALLOW,
  resolveWebRtcMode,
  applyWebRtcPolicy,
  installWebRtcPolicyHook,
} from '../src/main/webrtc-policy.js'

test('默认策略为内核级 disable_non_proxied_udp', () => {
  assert.equal(WEBRTC_POLICY_SAFE, 'disable_non_proxied_udp')
  assert.equal(WEBRTC_MODE_BLOCK, 'disable_non_proxied_udp')
  assert.equal(resolveWebRtcMode({}), 'disable_non_proxied_udp')
  assert.equal(resolveWebRtcMode({ FXK_WEBRTC: '' }), 'disable_non_proxied_udp')
  assert.equal(resolveWebRtcMode({ FXK_WEBRTC: 'disable_non_proxied_udp' }), 'disable_non_proxied_udp')
  assert.equal(resolveWebRtcMode({ FXK_WEBRTC: 'hack' }), 'disable_non_proxied_udp')
})

test('支持 FXK_WEBRTC=default 与 default_public_interface_only', () => {
  assert.equal(WEBRTC_POLICY_DEFAULT, 'default')
  assert.equal(WEBRTC_MODE_ALLOW, 'default')
  assert.equal(WEBRTC_POLICY_PUBLIC_ONLY, 'default_public_interface_only')
  assert.equal(resolveWebRtcMode({ FXK_WEBRTC: 'default' }), 'default')
  assert.equal(resolveWebRtcMode({ FXK_WEBRTC: 'DEFAULT' }), 'default')
  assert.equal(resolveWebRtcMode({ FXK_WEBRTC: 'default_public_interface_only' }), 'default_public_interface_only')
})

test('applyWebRtcPolicy 正确调用 webContents.setWebRTCIPHandlingPolicy 且防御异常对象', () => {
  const calls = []
  const fakeWc = {
    isDestroyed: () => false,
    setWebRTCIPHandlingPolicy: (p) => calls.push(p),
  }
  assert.equal(applyWebRtcPolicy(fakeWc, {}), 'disable_non_proxied_udp')
  assert.equal(applyWebRtcPolicy(fakeWc, { FXK_WEBRTC: 'default' }), 'default')
  assert.deepEqual(calls, ['disable_non_proxied_udp', 'default'])

  const destroyedWc = {
    isDestroyed: () => true,
    setWebRTCIPHandlingPolicy: () => { throw new Error('should not call') },
  }
  assert.equal(applyWebRtcPolicy(destroyedWc, {}), null)
  assert.equal(applyWebRtcPolicy(null, {}), null)
})

test('installWebRtcPolicyHook 同时覆盖已有与新建 webContents', () => {
  const listeners = new Map()
  const applied = []
  const makeWc = (id) => ({
    id,
    isDestroyed: () => false,
    setWebRTCIPHandlingPolicy: (p) => applied.push([id, p]),
  })
  const mockApp = {
    on: (ev, fn) => listeners.set(ev, fn),
  }
  const mockWebContents = {
    getAllWebContents: () => [makeWc('existing')],
  }

  const mode = installWebRtcPolicyHook(mockApp, mockWebContents, {})
  assert.equal(mode, 'disable_non_proxied_udp')
  assert.ok(listeners.has('web-contents-created'))

  listeners.get('web-contents-created')({}, makeWc('created-later'))
  assert.deepEqual(applied, [
    ['existing', 'disable_non_proxied_udp'],
    ['created-later', 'disable_non_proxied_udp'],
  ])
})

test('主进程已挂入内核级 WebRTC 钩子且已移除页面级 JS 覆写', () => {
  const mainSrc = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8')
  assert.match(mainSrc, /installWebRtcPolicyHook\(app, webContents\)/)

  const preloadSrc = fs.readFileSync(new URL('../src/preload/webview-preload.cjs', import.meta.url), 'utf8')
  assert.doesNotMatch(preloadSrc, /webrtc-guard\.cjs/)
  assert.equal(fs.existsSync(new URL('../src/preload/webrtc-guard.cjs', import.meta.url)), false)
})
