import test from 'node:test'
import fs from 'node:fs'
import assert from 'node:assert/strict'

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
const gatewaySrc = read('../src/main/agent/gateway.js')
const driverSrc = read('../src/main/agent/driver.js')
const ctlSrc = read('../bin/fxkctl.mjs')

/** 从源码里截出一个方法/函数（含首尾大括号），用于零 electron 依赖的行为测试。 */
function extractBlock(src, startMarker) {
  const start = src.indexOf(startMarker)
  assert.ok(start >= 0, `源码里找不到 ${startMarker}`)
  // 先跳过参数表（默认参数里可能有 {}），再定位函数体大括号
  const paren = src.indexOf('(', start)
  let pd = 0
  let bodyBrace = -1
  for (let i = paren; i < src.length; i++) {
    if (src[i] === '(') pd++
    else if (src[i] === ')') {
      pd--
      if (pd === 0) { bodyBrace = src.indexOf('{', i); break }
    }
  }
  assert.ok(bodyBrace >= 0, `找不到函数体：${startMarker}`)
  let depth = 0
  for (let i = bodyBrace; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  throw new Error(`大括号不配对：${startMarker}`)
}

test('gateway：handleMcp 补齐 scripts/silentByDefault，ui-eval 路由只保留一份', () => {
  assert.equal((gatewaySrc.match(/\/debug\/ui-eval/g) || []).length, 1)
  assert.match(gatewaySrc, /handleMcp\(body,\s*\{[^}]*\bscripts\b[^}]*\bsilentByDefault\b[^}]*\}\)/)
  assert.match(gatewaySrc, /const\s*\{[^}]*\bscripts\b[^}]*\bsilentByDefault\b[^}]*\}\s*=\s*ctx/)
  assert.match(gatewaySrc, /serverInfo:\s*\{\s*name:\s*'strata-browser',\s*version:\s*app\.getVersion\(\)\s*\}/)
  assert.match(gatewaySrc, /name:\s*'Strata'/)
  assert.match(gatewaySrc, /app:\s*'strata-browser'/)
})

test('driver：通用站点跳过 CRM 轮询，waitFor 不再走全页 snapshot', () => {
  const smart = extractBlock(driverSrc, 'async smartPress(')
  assert.ok(smart.includes("opts.diagnose === 'crm'"))
  assert.ok(smart.includes('/fxiaoke\\.com/i.test(wc.getURL())'))
  assert.ok(smart.includes('_mutEnd(id, tabId, crm ? 380 : 120)'))
  assert.ok(smart.includes('_mutEnd(id, tabId, crm ? 450 : 120)'))

  const diag = extractBlock(driverSrc, 'async _diagnose(')
  assert.ok(diag.includes('if (crm && (after.form || 0) === 0 && Number(changed) > 0)'))

  const wait = extractBlock(driverSrc, 'async waitFor(')
  assert.doesNotMatch(wait, /this\.snapshot/)
  assert.ok(wait.includes('sleep(250)'))
  assert.ok(wait.includes('document.body'))
  assert.ok(wait.includes('innerText'))
  assert.ok(wait.includes('querySelector(q.selector)'))
  assert.ok(wait.includes('location.href'))
  assert.ok(wait.includes('data-fxk-ref'))
})

test('driver：CDP 避让 Google 登录页并维护 Agent 闲置释放定时器', () => {
  assert.ok(driverSrc.includes("import { isGoogleAuthCdpBypassUrl } from '../region-profile.js'"))
  assert.ok(driverSrc.includes('Google 登录页禁止附着 CDP debugger（防 rrk=46）'))
  assert.ok(driverSrc.includes('__fxkAgentAttachedDebugger'))
  assert.ok(driverSrc.includes('__fxkRegionId'))
  assert.ok(driverSrc.includes('isDevToolsOpened'))
  assert.ok(driverSrc.includes('CDP_IDLE_DETACH_MS = 90_000'))
})

test('driver.waitFor 行为：每 250ms 轻量探测，命中即返回且不调用 snapshot', async () => {
  const sleeps = []
  const factory = new Function('sleep', `return ({ ${extractBlock(driverSrc, 'async waitFor(')} })`)
  const { waitFor } = factory(async (ms) => { sleeps.push(ms) })

  let probes = 0
  const driver = {
    snapshot: () => { throw new Error('waitFor 不应调用 snapshot') },
    js: async (id, tabId, code) => {
      probes++
      assert.equal(id, 'c1')
      assert.equal(tabId, 't1')
      assert.ok(code.includes('document.body'))
      assert.ok(code.includes('"text":"完成"'))
      return probes >= 2 ? { ok: true, href: 'https://example.com/done' } : { ok: false, href: 'https://example.com/' }
    },
  }

  const r = await waitFor.call(driver, 'c1', { text: '完成', timeoutMs: 2000 }, 't1')
  assert.equal(r.ok, true)
  assert.equal(r.matched, '完成')
  assert.equal(r.url, 'https://example.com/done')
  assert.deepEqual(sleeps, [250])
  assert.equal(probes, 2)

  const timeout = await waitFor.call({ js: async () => ({ ok: false, href: 'https://example.com/wait' }) }, 'c1', { selector: '#nope', timeoutMs: 20 }, 't1')
  assert.equal(timeout.ok, false)
  assert.equal(timeout.reason, 'timeout')
  assert.equal(timeout.lastUrl, 'https://example.com/wait')
})

test('driver._diagnose 行为：crm=false 跳过 3×400ms，crm=true 保留观察窗口', async () => {
  const sleeps = []
  const factory = new Function('sleep', `return ({ ${extractBlock(driverSrc, 'async _diagnose(')} })`)
  const { _diagnose } = factory(async (ms) => { sleeps.push(ms) })

  const makeDriver = () => ({
    js: async (id, tabId, code) => {
      if (code.includes('__fxkBb')) return { hash: '', dlg: 0, form: 0, panel: 0, steplist: false }
      return { hash: '', dlg: 0, form: 0, panel: 0, steplist: false, steplistText: '' }
    },
  })

  const generic = await _diagnose.call(makeDriver(), 'c1', 't1', 3, { crm: false })
  assert.deepEqual(sleeps, [])
  assert.equal(generic.verdict, 'changed_some')

  sleeps.length = 0
  const crm = await _diagnose.call(makeDriver(), 'c1', 't1', 3, { crm: true })
  assert.deepEqual(sleeps, [400, 400, 400])
  assert.equal(crm.verdict, 'changed_some')
})

test('driver.cdp 行为：Google 登录页拒绝 attach，普通页 attach 后标记并续期', async () => {
  const factory = new Function('isGoogleAuthCdpBypassUrl', `return ({ ${extractBlock(driverSrc, 'async cdp(')} })`)
  const { cdp } = factory((u) => /^https:\/\/accounts\.google\.com/.test(String(u || '')))

  let attached = false
  const cmds = []
  const wc = {
    getURL: () => 'https://accounts.google.com/v3/signin/identifier',
    debugger: {
      isAttached: () => attached,
      attach: () => { attached = true },
      sendCommand: async (m) => { cmds.push(m); return {} },
    },
  }
  let renewed = 0
  const self = { _armCdpIdleDetach: () => { renewed++ } }

  await assert.rejects(
    () => cdp.call(self, wc, 'Runtime.evaluate', {}),
    /Google 登录页禁止附着 CDP debugger（防 rrk=46）/,
  )
  assert.equal(attached, false)
  assert.equal(cmds.length, 0)

  wc.getURL = () => 'https://example.com/'
  const out = await cdp.call(self, wc, 'Runtime.evaluate', { expression: '1' })
  assert.equal(attached, true)
  assert.equal(wc.__fxkAgentAttachedDebugger, true)
  assert.equal(renewed, 1)
  assert.deepEqual(cmds, ['Emulation.setFocusEmulationEnabled', 'Runtime.evaluate'])
  assert.deepEqual(out, {})
})

test('driver._armCdpIdleDetach 行为：90s 到期无占用才 detach，地区覆写时让位', () => {
  const factory = new Function('CDP_IDLE_DETACH_MS', `return ({ ${extractBlock(driverSrc, '_armCdpIdleDetach(wc) {')} })`)
  const { _armCdpIdleDetach } = factory(90_000)

  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  let scheduled = null
  globalThis.setTimeout = (fn, ms) => { scheduled = { fn, ms }; return { unref() {} } }
  globalThis.clearTimeout = () => {}

  try {
    const makeWc = (extra = {}) => {
      let attached = true
      return {
        __fxkAgentAttachedDebugger: true,
        isDestroyed: () => false,
        isDevToolsOpened: () => false,
        debugger: { isAttached: () => attached, detach: () => { attached = false } },
        ...extra,
      }
    }

    const wc = makeWc()
    _armCdpIdleDetach.call({}, wc)
    assert.equal(scheduled.ms, 90_000)
    scheduled.fn()
    assert.equal(wc.__fxkAgentAttachedDebugger, false)

    const regionWc = makeWc({ __fxkRegionId: 'us-west' })
    _armCdpIdleDetach.call({}, regionWc)
    scheduled.fn()
    assert.equal(regionWc.__fxkAgentAttachedDebugger, true)
  } finally {
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  }
})

test('fxkctl：网关路径优先 Strata，支持 containers/tabs 与 --tab', () => {
  assert.match(ctlSrc, /const CANDIDATES = \[\s*'Library\/Application Support\/Strata\/gateway\.json'/)
  assert.match(ctlSrc, /case 'list':\s*\n\s*case 'containers':/)
  assert.match(ctlSrc, /case 'tabs':/)
  assert.ok(ctlSrc.includes("call('GET', `/containers/${args[0]}/tabs`)"))
  assert.equal((ctlSrc.match(/splitTabArg\(args\.slice\(1\)\)/g) || []).length, 5)
  assert.ok(ctlSrc.includes("if (a === '--tab')"))
  assert.ok(ctlSrc.includes("a.startsWith('--tab=')"))
})

test('fxkctl splitTabArg 行为：--tab= 与 --tab 均解析，位置参数保持兼容', () => {
  const splitTabArg = new Function(`${extractBlock(ctlSrc, 'function splitTabArg(')}; return splitTabArg`)()
  assert.deepEqual(splitTabArg(['--tab=t1', 'x', 'y']), { positional: ['x', 'y'], tab: 't1' })
  assert.deepEqual(splitTabArg(['x', '--tab', 't2', 'y']), { positional: ['x', 'y'], tab: 't2' })
  const plain = splitTabArg(['x', 'y'])
  assert.deepEqual(plain.positional, ['x', 'y'])
  assert.equal(plain.tab, undefined)
})
