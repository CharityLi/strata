import test from 'node:test'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {
  REGION_PROFILES,
  normalizeRegionProfileId,
  getRegionProfile,
  formatRegionSummary,
} from '../src/shared/region-profiles.js'
import {
  applyRegionToWebContents,
  applySessionRegion,
  installRegionProfileHook,
  getRegionIdForSession,
  getRegionIdForPartition,
  isGoogleAuthCdpBypassUrl,
} from '../src/main/region-profile.js'

test('地区预设归一化与别名解析正确', () => {
  assert.ok(REGION_PROFILES.length >= 5)
  assert.equal(normalizeRegionProfileId(''), '')
  assert.equal(normalizeRegionProfileId(null), '')
  assert.equal(normalizeRegionProfileId('default'), '')
  assert.equal(normalizeRegionProfileId('invalid-region'), '')
  assert.equal(normalizeRegionProfileId('us'), 'us-west')
  assert.equal(normalizeRegionProfileId('US-EAST'), 'us-east')
  assert.equal(normalizeRegionProfileId('gb'), 'uk')

  const us = getRegionProfile('us-west')
  assert.equal(us?.locale, 'en-US')
  assert.equal(us?.acceptLanguages, 'en-US,en')
  assert.equal(us?.timezone, 'America/Los_Angeles')
  assert.match(formatRegionSummary('us-west'), /en-US/)
  assert.equal(formatRegionSummary(''), '')
})

test('默认容器不触发 debugger.attach，地区容器按序下发原生 CDP 覆写并支持清除', async () => {
  const cmds = []
  let attached = false
  const wc = {
    isDestroyed: () => false,
    isDevToolsOpened: () => false,
    debugger: {
      isAttached: () => attached,
      attach: (v) => { attached = true; cmds.push(['attach', v]) },
      sendCommand: async (m, p) => { cmds.push([m, p]); return {} },
    },
  }

  // 默认容器零开销跳过
  const skipped = await applyRegionToWebContents(wc, '')
  assert.equal(skipped.skipped, true)
  assert.equal(attached, false)
  assert.equal(cmds.length, 0)

  // 套用美西预设
  const applied = await applyRegionToWebContents(wc, 'us-west')
  assert.equal(applied.ok, true)
  assert.equal(applied.region, 'us-west')
  assert.equal(attached, true)
  assert.equal(cmds[0][0], 'attach')
  assert.deepEqual(cmds[1], ['Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' }])
  assert.deepEqual(cmds[2], ['Emulation.setLocaleOverride', { locale: 'en-US' }])
  assert.deepEqual(cmds[3], ['Emulation.setUserAgentOverride', { userAgent: '', acceptLanguage: 'en-US,en' }])
  assert.equal(cmds[4][0], 'Emulation.setGeolocationOverride')
  assert.equal(cmds[4][1].latitude, 34.0522)

  // 重复套用同预设幂等命中缓存
  const cached = await applyRegionToWebContents(wc, 'us-west')
  assert.equal(cached.cached, true)
  assert.equal(cmds.length, 5)

  // 清除回系统默认
  const cleared = await applyRegionToWebContents(wc, '')
  assert.equal(cleared.ok, true)
  assert.equal(cleared.region, '')
  assert.deepEqual(cmds.slice(5), [
    ['Emulation.setTimezoneOverride', { timezoneId: '' }],
    ['Emulation.setLocaleOverride', { locale: '' }],
    ['Emulation.setUserAgentOverride', { userAgent: '', acceptLanguage: '' }],
    ['Emulation.clearGeolocationOverride', {}],
  ])
})

test('setLocaleOverride 报 already in effect 时自动先清空再重试', async () => {
  const calls = []
  let firstLocaleErr = true
  const wc = {
    isDestroyed: () => false,
    isDevToolsOpened: () => false,
    debugger: {
      isAttached: () => true,
      attach: () => {},
      sendCommand: async (m, p) => {
        calls.push([m, p])
        if (m === 'Emulation.setLocaleOverride' && p.locale === 'ja-JP' && firstLocaleErr) {
          firstLocaleErr = false
          throw new Error('Another locale override is already in effect')
        }
        return {}
      },
    },
  }

  const res = await applyRegionToWebContents(wc, 'jp')
  assert.equal(res.ok, true)
  assert.deepEqual(
    calls.filter(([m]) => m === 'Emulation.setLocaleOverride'),
    [
      ['Emulation.setLocaleOverride', { locale: 'ja-JP' }],
      ['Emulation.setLocaleOverride', { locale: '' }],
      ['Emulation.setLocaleOverride', { locale: 'ja-JP' }],
    ],
  )
})

test('applySessionRegion 与 installRegionProfileHook 联动覆盖已有与新建 webContents，并避让 DevTools', async () => {
  const sesUs = { name: 'ses-us' }
  const sessionMod = { fromPartition: (p) => (p === 'persist:fxk-us' ? sesUs : { name: p }) }
  const acceptCalls = []
  const listeners = new Map()
  const mockApp = {
    on: (ev, fn) => listeners.set(ev, fn),
    getPreferredSystemLanguages: () => ['zh-CN'],
  }

  const makeWc = (ses, devtools = false) => {
    const evs = new Map()
    const cdp = []
    let attached = false
    return {
      session: ses,
      cdp,
      evs,
      devtools,
      isDestroyed: () => false,
      isDevToolsOpened: () => devtools,
      on: (ev, fn) => evs.set(ev, fn),
      debugger: {
        isAttached: () => attached,
        attach: () => { attached = true },
        sendCommand: async (m, p) => { cdp.push([m, p]); return {} },
      },
    }
  }

  const existingWc = makeWc(sesUs, false)
  const mockWebContents = { getAllWebContents: () => [existingWc] }

  installRegionProfileHook(mockApp, mockWebContents)

  const profile = applySessionRegion('persist:fxk-us', 'us-west', {
    sessionMod,
    webContentsMod: mockWebContents,
    appMod: mockApp,
    applyAcceptLanguages: (part, lang) => acceptCalls.push([part, lang]),
  })
  assert.equal(profile?.id, 'us-west')
  assert.equal(getRegionIdForSession(sesUs), 'us-west')
  assert.equal(getRegionIdForPartition('persist:fxk-us'), 'us-west')
  assert.deepEqual(acceptCalls, [['persist:fxk-us', 'en-US,en']])

  // 等待微任务让已有 wc 完成 CDP
  await new Promise((r) => setTimeout(r, 10))
  assert.ok(existingWc.cdp.some(([m, p]) => m === 'Emulation.setTimezoneOverride' && p.timezoneId === 'America/Los_Angeles'))

  // 模拟新开页签（且先开了 DevTools，关闭后再补挂）
  const newWc = makeWc(sesUs, true)
  newWc.getURL = () => 'https://ipleak.net/'
  listeners.get('web-contents-created')({}, newWc)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(newWc.cdp.length, 0)

  newWc.isDevToolsOpened = () => false
  newWc.evs.get('devtools-closed')()
  await new Promise((r) => setTimeout(r, 10))
  assert.ok(newWc.cdp.some(([m, p]) => m === 'Emulation.setTimezoneOverride' && p.timezoneId === 'America/Los_Angeles'))
})

test('Google 登录页自动暂离 CDP debugger（防 rrk=46），跳离后自动恢复地区覆写', async () => {
  assert.equal(isGoogleAuthCdpBypassUrl('https://accounts.google.com/v3/signin/identifier'), true)
  assert.equal(isGoogleAuthCdpBypassUrl('https://accounts.youtube.com/accounts/CheckConnection'), true)
  assert.equal(isGoogleAuthCdpBypassUrl('https://gemini.google.com/app'), false)
  assert.equal(isGoogleAuthCdpBypassUrl('https://www.google.com/'), false)

  const sesUs = { name: 'ses-us-google' }
  const sessionMod = { fromPartition: () => sesUs }
  const listeners = new Map()
  const mockApp = { on: (ev, fn) => listeners.set(ev, fn) }
  installRegionProfileHook(mockApp, { getAllWebContents: () => [] })
  applySessionRegion('persist:fxk-us-g', 'us-west', {
    sessionMod,
    webContentsMod: { getAllWebContents: () => [] },
    appMod: mockApp,
  })

  const evs = new Map()
  const eventsLog = []
  let attached = false
  let curUrl = ''
  const wc = {
    session: sesUs,
    isDestroyed: () => false,
    isDevToolsOpened: () => false,
    getURL: () => curUrl,
    on: (ev, fn) => evs.set(ev, fn),
    debugger: {
      isAttached: () => attached,
      attach: () => { attached = true; eventsLog.push('attach') },
      detach: () => { attached = false; eventsLog.push('detach') },
      sendCommand: async (m, p) => { eventsLog.push(m + ':' + (p.timezoneId || p.locale || p.acceptLanguage || '')); return {} },
    },
  }

  // 1. 新建空白页签不提前 attach
  listeners.get('web-contents-created')({}, wc)
  assert.equal(attached, false)

  // 2. 先去普通网站 → 自动 attach 并设美西时区
  curUrl = 'https://www.google.com/'
  evs.get('did-start-navigation')({}, curUrl, false, true)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(attached, true)

  // 3. 跳转 Google 登录页 → 自动 detach，防 rrk=46
  curUrl = 'https://accounts.google.com/v3/signin/identifier'
  evs.get('will-navigate')({}, curUrl)
  assert.equal(attached, false)
  evs.get('did-start-navigation')({}, curUrl, false, true)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(attached, false)

  // 4. 登录完成跳回 Gemini → 自动重新挂上美西时区
  curUrl = 'https://gemini.google.com/app'
  evs.get('did-start-navigation')({}, curUrl, false, true)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(attached, true)
})

test('主进程、IPC、preload 与 UI 均已正确接线', () => {
  const mainSrc = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8')
  assert.match(mainSrc, /installRegionProfileHook\(app, webContents\)/)

  const mgrSrc = fs.readFileSync(new URL('../src/main/container-manager.js', import.meta.url), 'utf8')
  assert.match(mgrSrc, /setContainerRegion\(/)
  assert.match(mgrSrc, /applyContainerRegion\(/)

  const ipcSrc = fs.readFileSync(new URL('../src/main/ipc/container-ipc.js', import.meta.url), 'utf8')
  assert.match(ipcSrc, /fxk:container:setRegion/)

  const preloadSrc = fs.readFileSync(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8')
  assert.match(preloadSrc, /setContainerRegion:/)

  const modalSrc = fs.readFileSync(new URL('../src/ui/components/Modals/SimpleModals.tsx', import.meta.url), 'utf8')
  assert.match(modalSrc, /REGION_PROFILES/)
  assert.match(modalSrc, /setContainerRegion/)

  const vhSrc = fs.readFileSync(new URL('../src/main/view-host.js', import.meta.url), 'utf8')
  assert.match(vhSrc, /startsWith\(['"]temp:['"]\)/)
})
