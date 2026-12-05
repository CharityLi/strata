import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { agentActivity } from '../src/main/container/agent-activity.js'
import {
  INTERNAL_BROWSER_CDP_METHODS,
  REGION_EMULATION_METHODS,
  bindWebContentsAutoDetect,
  isAgentControlledCdpMethod,
  withInternalDebugger,
} from '../src/main/agent/auto-detect.js'
import { describeBatchStep, runBatch } from '../src/main/agent/batch.js'

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8')

/** 从源码里截出一个方法/函数（含首尾大括号），用于零 electron 依赖的行为测试。 */
function extractBlock(src, startMarker) {
  const start = src.indexOf(startMarker)
  assert.ok(start >= 0, `源码里找不到 ${startMarker}`)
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

function makeActivityManager() {
  return Object.assign(Object.create(agentActivity), {
    agentActive: new Map(),
    win: null,
    _emitAgent() {},
  })
}

test('agentActivityState：containers/tabs 结构、detail 截断与 TTL 自动熄灭', () => {
  const m = makeActivityManager()
  const timers = []
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  globalThis.setTimeout = (fn, ms) => {
    const t = { fn, ms, unref() {} }
    timers.push(t)
    return t
  }
  globalThis.clearTimeout = () => {}

  try {
    m.markAgentActive('c1', 't1', 'click', 'agentA', '新建客户')
    let state = m.agentActivityState()
    assert.equal(state.containers.c1.active, true)
    assert.deepEqual(state.containers.c1.tabs, ['t1'])
    assert.equal(state.tabs.t1.containerId, 'c1')
    assert.equal(state.tabs.t1.tabId, 't1')
    assert.equal(state.tabs.t1.actor, 'agentA')
    assert.equal(state.tabs.t1.op, 'click')
    assert.equal(state.tabs.t1.detail, '新建客户')
    assert.equal(state.tabs.t1.count, 1)
    assert.equal(state.tabs.t1.pinned, false)
    assert.equal(timers[0].ms, 90000)

    // 两个 Agent 操作同一个页签：tabs 聚合 count/ops，但仍是同一条页签记录
    m.markAgentActive('c1', 't1', 'fill', 'agentB', '客户名称')
    state = m.agentActivityState()
    assert.equal(state.tabs.t1.count, 2)
    assert.equal(state.tabs.t1.ops, 2)
    assert.equal(state.containers.c1.count, 2)

    // detail 截断至 48 字符
    m.markAgentActive('c2', 't2', 'operate', 'agentA', 'x'.repeat(80))
    assert.equal(m.agentActivityState().tabs.t2.detail.length, 48)

    // TTL 到期：执行定时器后记录整体消失
    for (const t of timers) t.fn()
    assert.deepEqual(m.agentActivityState(), { containers: {}, tabs: {} })
    assert.deepEqual(m.agentActivitySnapshot(), [])
  } finally {
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClearTimeout
  }
})

test('auto-detect：普通 CDP 命令触发 markAgentActive，严格忽略地区覆写与 DevTools', async () => {
  const calls = []
  const handlers = {}
  const manager = {
    tabWc: new Map([['t1', 7]]),
    list: () => [{ id: 'c1', tabs: [{ id: 't1' }] }],
    markAgentActive: (...args) => calls.push(args),
  }
  let devtools = false
  const wc = {
    id: 7,
    isDevToolsOpened: () => devtools,
    __fxkRegionAttachedDebugger: false,
    debugger: {
      sendCommand: async (method) => ({ method }),
      on: (ev, cb) => { handlers[ev] = cb },
    },
  }

  assert.equal(bindWebContentsAutoDetect(wc, manager), true)
  // 幂等：重复绑定不重复包装 / 不重复监听
  bindWebContentsAutoDetect(wc, manager)

  const out = await wc.debugger.sendCommand('Runtime.evaluate', { expression: '1' })
  assert.deepEqual(out, { method: 'Runtime.evaluate' })
  assert.deepEqual(calls, [['c1', 't1', 'cdp:Runtime.evaluate', 'agent', 'Runtime.evaluate']])

  calls.length = 0
  for (const method of REGION_EMULATION_METHODS) {
    await wc.debugger.sendCommand(method, {})
    assert.equal(isAgentControlledCdpMethod(method), false)
  }
  await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  assert.equal(calls.length, 0)

  devtools = true
  await wc.debugger.sendCommand('Input.dispatchMouseEvent', {})
  assert.equal(calls.length, 0)
  devtools = false

  handlers.attach()
  assert.deepEqual(calls, [['c1', 't1', 'cdp:attach', 'agent', 'debugger']])

  calls.length = 0
  wc.__fxkRegionAttachedDebugger = true
  handlers.attach()
  assert.equal(calls.length, 0)

  // 未知 / 空 method 不误判
  assert.equal(isAgentControlledCdpMethod(''), false)
  assert.equal(isAgentControlledCdpMethod('Page.navigate'), true)

  // 浏览器内部保活方法（power.js 休眠/唤醒/强刷）一律排除，不误点亮 Agent 光效
  for (const method of INTERNAL_BROWSER_CDP_METHODS) {
    assert.equal(isAgentControlledCdpMethod(method), false)
  }

  // withInternalDebugger 作用域内的 attach 与 Page.captureScreenshot 全部静默抑制
  calls.length = 0
  wc.__fxkRegionAttachedDebugger = false
  wc.__fxkPowerAttachedDebugger = false
  await withInternalDebugger(wc, async () => {
    handlers.attach()
    await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'jpeg', quality: 20 })
    await wc.debugger.sendCommand('Page.setWebLifecycleState', { state: 'active' })
    await wc.debugger.sendCommand('Page.bringToFront', {})
  })
  assert.equal(calls.length, 0)

  // 作用域结束后，真正的 Agent CDP 仍能被自动检测
  await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][2], 'cdp:Page.captureScreenshot')
})

test('ViewportHost.syncGeometry：agent-controlled 时原生视图内缩 3px 留出流光边框', () => {
  const src = read('../src/ui/components/ViewportHost.tsx')
  assert.match(src, /pane\.classList\.contains\('agent-controlled'\)\s*\?\s*3\s*:\s*0/)
  assert.match(src, /r\.left \+ inset/)
  assert.match(src, /r\.width - inset \* 2/)
  assert.match(src, /r\.height - inset \* 2/)
  assert.match(src, /agent-controlled/)
  assert.match(src, /agent-paused/)
  assert.match(src, /agent-takeover-bar/)
})

test('ViewportHost 几何巡检：位移但尺寸不变的布局变化也能收敛（防止原生视图错位）', () => {
  const src = read('../src/ui/components/ViewportHost.tsx')
  // ResizeObserver 只在尺寸变化时回调；接管条 / 收藏栏这类「整体下移、尺寸不变」的变化
  // 必须靠巡检兜底，否则原生 WebContentsView 停在旧位置 → 页面顶部被裁、底部留白。
  assert.match(src, /lastGeomRef/)
  assert.match(src, /window\.setInterval\(/)
  assert.match(src, /document\.visibilityState === 'visible'/)
  // 几何没变时不许重复打扰主进程
  assert.match(src, /if \(lastGeomRef\.current\.get\(tid\) === key\) return/)
  // 切容器 / 切页签 / 接管态变化时强制重新对齐一次
  assert.match(src, /lastGeomRef\.current\.clear\(\)/)
})

test('driver._cursor：Google 登录页与关闭页内光标设置时都不注入', async () => {
  const driverSrc = read('../src/main/agent/driver.js')
  const factory = new Function(
    'isGoogleAuthCdpBypassUrl',
    'currentActor',
    'webContents',
    'CURSOR',
    `return ({ ${extractBlock(driverSrc, 'async _cursor(')} })`,
  )

  const calls = []
  const make = (url, settings = {}) => {
    const CURSOR = (d) => 'ok'
    const fn = factory(
      (u) => /^https:\/\/accounts\.google\.com/.test(String(u || '')),
      () => 'agent',
      { fromId: () => ({ getURL: () => url, isDestroyed: () => false }) },
      CURSOR,
    )
    const self = {
      manager: {
        get: () => ({ activeTabId: 't1', tabs: new Map([['t1', { url }]]) }),
        webContentsIdOf: () => 9,
        readSettings: () => ({ agentPageCursor: true, ...settings }),
      },
      js: async (...args) => { calls.push(args) },
      _seq: new Map(),
    }
    return { _cursor: fn._cursor, self }
  }

  const google = make('https://accounts.google.com/v3/signin/identifier')
  await google._cursor.call(google.self, 'c1', 't1', { x: 1, y: 1, w: 20, h: 20 }, '登录', 'click')
  assert.equal(calls.length, 0)

  const disabled = make('https://example.com/', { agentPageCursor: false })
  await disabled._cursor.call(disabled.self, 'c1', 't1', { x: 1, y: 1, w: 20, h: 20 }, '点击', 'click')
  assert.equal(calls.length, 0)

  const enabled = make('https://example.com/')
  await enabled._cursor.call(enabled.self, 'c1', 't1', { x: 1, y: 1, w: 20, h: 20 }, '点击', 'click')
  assert.equal(calls.length, 1)
  assert.ok(String(calls[0][2]).includes('"kind":"click"'))

  // 无坐标步骤（如打开/读取）也能注入整页光效并累积历史步骤
  await enabled._cursor.call(enabled.self, 'c1', 't1', null, 'bing.com', 'open', null, { stepIndex: 2, stepTotal: 5, next: ['读取页面'] })
  assert.equal(calls.length, 2)
  assert.ok(String(calls[1][2]).includes('"stepIndex":2'))
  assert.ok(String(calls[1][2]).includes('"stepTotal":5'))
  assert.ok(String(calls[1][2]).includes('"history":['))
})

test('Ego 全页光效 cursor.js 源码与 batch.js 步骤透传校验', async () => {
  const cursorSrc = read('../src/main/agent/inject/cursor.js')
  assert.equal(typeof new Function(`return (${cursorSrc})`)(), 'function', 'cursor.js 必须导出可执行函数而非立即调用')
  assert.match(cursorSrc, /var VER = 10/)
  assert.match(cursorSrc, /inset 0 0 0 2\.5px/)
  assert.match(cursorSrc, /topBeam/)
  assert.match(cursorSrc, /stepsPanel/)
  assert.match(cursorSrc, /spCoord/)
  assert.match(cursorSrc, /dd\.exit/)

  const seenHuds = []
  const mockDriver = {
    goto: async (_c, _u, _t, _to, opts) => { seenHuds.push({ op: 'goto', hud: opts?.hud }); return { ok: true } },
    fill: async (_c, _r, _txt, _t, opts) => { seenHuds.push({ op: 'fill', hud: opts?.hud }); return { ok: true } },
    click: async (_c, _r, _t, opts) => { seenHuds.push({ op: 'click', hud: opts?.hud }); return { ok: true } },
  }
  const res = await runBatch(mockDriver, 'c1', 't1', {
    steps: [
      { op: 'goto', url: 'https://www.bing.com' },
      { op: 'fill', ref: '#sb_form_q', text: 'Strata' },
      { op: 'click', ref: '#search_icon' },
    ],
  })
  assert.equal(res.ok, true)
  assert.equal(seenHuds.length, 3)
  assert.equal(seenHuds[0].hud.stepIndex, 1)
  assert.equal(seenHuds[0].hud.stepTotal, 3)
  assert.equal(seenHuds[0].hud.next.length, 2)
  assert.match(describeBatchStep({ op: 'fill', ref: '搜索框', text: 'Strata' }), /输入 搜索框 = Strata/)
})

test('warmView / ensure-view：后台新建页签必须自带 url 与 partition（否则停在 about:blank）', () => {
  const cm = read('../src/main/container-manager.js')
  const store = read('../src/ui/store/useBrowserStore.ts')
  // 主进程预热 IPC：必须带齐渲染层建视图所需的三件套，不能只发 containerId+tabId
  assert.match(cm, /_warmQueue\.push\(\{/)
  assert.match(cm, /partition: found\?\.container\?\.partition/)
  assert.match(cm, /url: found\?\.tab\?\.url \|\| 'about:blank'/)
  // 渲染层：job 优先、store 兜底（反过来查不到新页签就会退化成 about:blank）
  assert.match(store, /const resolvedCid = containerId \|\| cont\?\.id/)
  assert.match(store, /const resolvedPartition = partition \|\| cont\?\.partition/)
  assert.match(store, /url: url \|\| tab\?\.url \|\| 'about:blank'/)
})
