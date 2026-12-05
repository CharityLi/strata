import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import {
  INTERACTIVE_ROLES,
  STRUCTURAL_ROLES,
  buildAxSnapshot,
  formatAxSnapshot,
  captureAxSnapshot,
  resolveAxNodeBox,
  extractPageText,
} from '../src/main/agent/ax-snapshot.js'
import {
  MAX,
  attachDiagnostics,
  setDialogPolicy,
  getDiagnostics,
} from '../src/main/agent/diagnostics.js'
import { interpolate, runBatch } from '../src/main/agent/batch.js'

const node = (id, role, name, extra = {}) => ({
  nodeId: id,
  role: { value: role },
  name: { value: name },
  ...extra,
})

test('buildAxSnapshot：过滤 ignored/无名冗余节点，编号与 refMap 正确', () => {
  assert.ok(INTERACTIVE_ROLES.has('button'))
  assert.ok(STRUCTURAL_ROLES.has('heading'))

  const nodes = [
    node('1', 'RootWebArea', '示例页面', { backendDOMNodeId: 1 }),
    node('2', 'heading', '页面标题', { parentId: '1', backendDOMNodeId: 2 }),
    node('3', 'textbox', '搜索', {
      parentId: '1',
      backendDOMNodeId: 3,
      value: { value: '关键词' },
      properties: [{ name: 'focused', value: { value: true } }],
    }),
    node('4', 'button', '提交', {
      parentId: '1',
      backendDOMNodeId: 4,
      properties: [{ name: 'disabled', value: { value: true } }],
    }),
    node('5', 'button', '', { parentId: '1', backendDOMNodeId: 5 }),
    node('6', 'generic', '', { parentId: '1', backendDOMNodeId: 6 }),
    node('7', 'button', '隐藏', { parentId: '1', backendDOMNodeId: 7, ignored: true }),
    node('8', 'img', '', { parentId: '1', backendDOMNodeId: 8 }),
    node('9', 'navigation', '主导航', { parentId: '1', backendDOMNodeId: 9 }),
    node('10', 'heading', '', { parentId: '1', backendDOMNodeId: 10 }),
  ]

  const data = buildAxSnapshot(nodes)
  assert.equal(data.truncated, false)
  assert.deepEqual(data.elements.map((e) => e.role), ['heading', 'textbox', 'button', 'button', 'navigation'])
  assert.deepEqual(data.elements.map((e) => e.ref), ['@1', '@2', '@3', '@4', '@5'])
  assert.equal(data.elements[0].name, '页面标题')
  assert.equal(data.elements[0].depth, 1)
  assert.equal(data.elements[1].value, '关键词')
  assert.equal(data.elements[1].focused, true)
  assert.equal(data.elements[2].disabled, true)
  assert.equal(data.elements[2].checked, false)
  assert.equal(data.refMap.get('@2'), 3)
  assert.equal(data.refMap.size, 5)

  const noStruct = buildAxSnapshot(nodes, { includeStructural: false })
  assert.deepEqual(noStruct.elements.map((e) => e.role), ['textbox', 'button', 'button'])

  const limited = buildAxSnapshot(nodes, { max: 2 })
  assert.equal(limited.truncated, true)
  assert.equal(limited.elements.length, 2)
  assert.equal(limited.refMap.size, 2)

  // 名称/值截断
  const long = buildAxSnapshot([
    node('1', 'button', 'x'.repeat(150), { backendDOMNodeId: 1, value: { value: 'y'.repeat(150) } }),
  ])
  assert.equal(long.elements[0].name.length, 100)
  assert.equal(long.elements[0].value.length, 120)
})

test('formatAxSnapshot：输出 [容器] 标题 / url / --- / @N 行', () => {
  const data = buildAxSnapshot([
    node('1', 'heading', '页面标题', { backendDOMNodeId: 1 }),
    node('2', 'textbox', '搜索', { backendDOMNodeId: 2, value: { value: 'abc' } }),
    node('3', 'button', '提交', { backendDOMNodeId: 3 }),
  ])
  const text = formatAxSnapshot(data, { containerName: '容器A', title: '示例', url: 'https://example.com/' })
  const lines = text.split('\n')
  assert.equal(lines[0], '[容器A] 示例')
  assert.equal(lines[1], 'url: https://example.com/')
  assert.equal(lines[2], '---')
  assert.match(lines[3], /^@1\s+heading\s+"页面标题"$/)
  assert.match(lines[4], /^@2\s+textbox\s+"搜索" value="abc"$/)
  assert.match(lines[5], /^@3\s+button\s+"提交"$/)
})

test('captureAxSnapshot：调用 getFullAXTree、缓存 refMap 并返回 url/title/mode', async () => {
  const calls = []
  const driver = {
    cdp: async (wc, method, params) => {
      calls.push([wc, method, params])
      return { nodes: [node('1', 'button', '提交', { backendDOMNodeId: 9 })] }
    },
  }
  const wc = { getURL: () => 'https://example.com/a', getTitle: () => '示例' }
  const out = await captureAxSnapshot(driver, wc, { max: 10 })
  assert.equal(calls[0][1], 'Accessibility.getFullAXTree')
  assert.deepEqual(calls[0][2], {})
  assert.equal(out.mode, 'ax')
  assert.equal(out.url, 'https://example.com/a')
  assert.equal(out.title, '示例')
  assert.equal(out.elements.length, 1)
  assert.equal(out.truncated, false)
  assert.equal(wc.__fxkAxRefMap.get('@1'), 9)
})

test('resolveAxNodeBox：getBoxModel 解析 content，失败时走 resolveNode 兜底', async () => {
  const calls = []
  let mode = 'box'
  const driver = {
    cdp: async (wc, method, params) => {
      calls.push([method, params])
      if (method === 'DOM.scrollIntoViewIfNeeded') return {}
      if (method === 'DOM.getBoxModel') {
        if (mode === 'box') {
          return { model: { content: [10, 20, 110, 20, 110, 70, 10, 70] } }
        }
        throw new Error('box model unavailable')
      }
      if (method === 'DOM.resolveNode') return { object: { objectId: 'obj-1' } }
      if (method === 'Runtime.callFunctionOn') {
        return { result: { value: { x: 1, y: 2, w: 3, h: 4 } } }
      }
      throw new Error(`unexpected ${method}`)
    },
  }
  const wc = { __fxkAxRefMap: new Map([['@1', 101], ['@2', 102]]) }

  const box = await resolveAxNodeBox(driver, wc, '@1')
  assert.deepEqual(box, { x: 10, y: 20, w: 100, h: 50, backendNodeId: 101 })
  assert.deepEqual(calls.slice(0, 2), [
    ['DOM.scrollIntoViewIfNeeded', { backendNodeId: 101 }],
    ['DOM.getBoxModel', { backendNodeId: 101 }],
  ])

  calls.length = 0
  mode = 'fallback'
  const fallback = await resolveAxNodeBox(driver, wc, '2')
  assert.deepEqual(fallback, { x: 1, y: 2, w: 3, h: 4, backendNodeId: 102 })
  assert.deepEqual(calls.map(([m]) => m), [
    'DOM.scrollIntoViewIfNeeded',
    'DOM.getBoxModel',
    'DOM.resolveNode',
    'Runtime.callFunctionOn',
  ])

  await assert.rejects(() => resolveAxNodeBox(driver, wc, '@404'), /AX ref not found/)
})

test('extractPageText：通过 jsIn 执行轻量提取并透传 maxChars', async () => {
  let seen = ''
  const driver = {
    jsIn: async (wc, code) => {
      seen = code
      return { url: 'https://example.com/', title: 'T', text: 'hello', headings: ['H'], links: [] }
    },
  }
  const out = await extractPageText(driver, {}, { maxChars: 321 })
  assert.equal(out.text, 'hello')
  assert.ok(seen.includes('const limit = 321'))
  assert.ok(seen.includes('script,style,noscript,svg'))
  assert.ok(seen.includes('links.length >= 40'))
})

function makeDiagWc() {
  const wc = new EventEmitter()
  const sent = []
  wc.debugger = {
    on: (event, cb) => wc.on(`debugger:${event}`, cb),
    sendCommand: async (method, params) => { sent.push([method, params]); return {} },
  }
  return { wc, sent }
}

test('diagnostics：console/network 环形上限 50，弹窗自动应答且策略可切换', async () => {
  assert.equal(MAX, 50)
  const { wc, sent } = makeDiagWc()

  const first = attachDiagnostics(wc, { dialogPolicy: 'dismiss' })
  attachDiagnostics(wc, { dialogPolicy: 'dismiss' })
  // 幂等：重复调用不会重复挂 console 监听
  assert.equal(wc.listenerCount('console-message'), 1)

  for (let i = 0; i < 60; i++) wc.emit('console-message', {}, 2, `warn-${i}`, i, 'app.js')
  wc.emit('console-message', {}, { level: 'error', message: 'obj-error', lineNumber: 9, sourceId: 'x.js' })
  let diag = getDiagnostics(wc)
  assert.equal(diag.console.length, 50)
  assert.equal(diag.console[0].message, 'warn-11')
  assert.equal(diag.console.at(-1).message, 'obj-error')

  for (let i = 0; i < 55; i++) {
    wc.emit('debugger:message', {}, 'Network.responseReceived', {
      response: { url: `https://e.com/${i}`, status: 404, statusText: 'Not Found', mimeType: 'text/html' },
    })
  }
  wc.emit('debugger:message', {}, 'Network.responseReceived', {
    response: { url: 'https://e.com/ok', status: 200, statusText: 'OK' },
  })
  wc.emit('debugger:message', {}, 'Network.loadingFailed', { requestId: 'r1', errorText: 'net::ERR_FAILED' })
  diag = getDiagnostics(wc)
  assert.equal(diag.network.length, 50)
  assert.ok(diag.network.some((n) => n.type === 'loadingFailed'))
  assert.ok(diag.network.filter((n) => n.type === 'response').every((n) => n.status === 404))

  wc.emit('did-fail-load', {}, -105, 'NAME_NOT_RESOLVED', 'https://bad.example/', true)
  wc.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  diag = getDiagnostics(wc)
  assert.equal(diag.errors.length, 2)
  assert.equal(diag.errors[0].type, 'did-fail-load')

  wc.emit('debugger:message', {}, 'Page.javascriptDialogOpening', {
    type: 'confirm', message: '确定？', url: 'https://e.com/', defaultPrompt: '',
  })
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(sent.at(-1), ['Page.handleJavaScriptDialog', { accept: false }])
  diag = getDiagnostics(wc)
  assert.equal(diag.dialogs.length, 1)
  assert.equal(diag.dialogs[0].type, 'confirm')
  assert.equal(diag.dialogPolicy, 'dismiss')

  assert.equal(setDialogPolicy(wc, 'accept'), 'accept')
  assert.equal(wc.__fxkDialogPolicy, 'accept')
  wc.emit('debugger:message', {}, 'Page.javascriptDialogOpening', {
    type: 'alert', message: 'hi', url: 'https://e.com/', defaultPrompt: '',
  })
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(sent.at(-1), ['Page.handleJavaScriptDialog', { accept: true }])
  assert.equal(getDiagnostics(wc).dialogs.length, 2)

  const cleared = getDiagnostics(wc, { clear: true })
  assert.equal(cleared.console.length, 50)
  const after = getDiagnostics(wc)
  assert.equal(after.console.length, 0)
  assert.equal(after.network.length, 0)
  assert.equal(after.dialogs.length, 0)
  assert.equal(after.errors.length, 0)
  assert.equal(after.dialogPolicy, 'accept')
  void first
})

test('interpolate：整串保留原类型，拼接转字符串，递归对象/数组', () => {
  const vars = { n: 3, obj: { a: 1 }, name: '世界' }
  assert.equal(interpolate('{{n}}', vars), 3)
  assert.deepEqual(interpolate('{{obj}}', vars), { a: 1 })
  assert.equal(interpolate('你好 {{name}}', vars), '你好 世界')
  assert.deepEqual(interpolate({ a: '{{n}}', b: ['x-{{name}}'] }, vars), { a: 3, b: ['x-世界'] })
  assert.equal(interpolate('{{missing}}', vars), '{{missing}}')
})

function makeBatchDriver() {
  const calls = []
  const driver = {
    async goto(cid, url, tid) {
      calls.push(['goto', cid, url, tid])
      return { ok: true, url }
    },
    async snapshot(cid, tid, opts) {
      calls.push(['snapshot', cid, tid, opts])
      return { elements: [{ ref: '@1', role: 'button' }] }
    },
    async click(cid, target, tid, opts) {
      calls.push(['click', cid, target, tid, opts])
      if (target === '#boom') throw new Error('click exploded')
      return { ok: true, target }
    },
    async fill(cid, ref, text, tid, opts) {
      calls.push(['fill', cid, ref, text, tid, opts])
      return { ok: true, ref, text }
    },
    async press(cid, key, tid) {
      calls.push(['press', cid, key, tid])
      return { ok: true, key }
    },
    async waitFor(cid, opts, tid) {
      calls.push(['waitFor', cid, opts, tid])
      return { ok: true, url: 'https://example.com/done' }
    },
    async screenshot(cid, tid, opts) {
      calls.push(['screenshot', cid, tid, opts])
      return { ok: true, path: opts.name }
    },
    async js(cid, tid, code) {
      calls.push(['js', cid, tid, code])
      if (code.includes('document.title')) return 'Demo'
      if (code.includes('#present')) return true
      if (code.includes('#missing')) return false
      return true
    },
  }
  return { driver, calls }
}

test('runBatch：多步执行、saveAs + {{var}} 插值、ifExists 跳过', async () => {
  const { driver, calls } = makeBatchDriver()
  const out = await runBatch(driver, 'c1', 't1', {
    vars: { path: 'a' },
    steps: [
      { op: 'goto', url: 'https://example.com/{{path}}' },
      { op: 'eval', expr: 'document.title', saveAs: 'title' },
      { op: 'fill', ref: '@1', text: 'Hello {{title}}' },
      { op: 'click', target: '#present', ifExists: '#present' },
      { op: 'click', target: '#missing', ifExists: '#missing' },
      { op: 'wait', text: '完成', timeoutMs: 500 },
      { op: 'screenshot', name: '{{title}}.png' },
    ],
  })

  assert.equal(out.ok, true)
  assert.equal(out.failedStep, undefined)
  assert.equal(out.steps.length, 7)
  assert.equal(out.steps[4].skipped, true)
  assert.equal(out.steps[4].reason, 'ifExists not found')
  assert.equal(out.vars.title, 'Demo')
  assert.ok(calls.some((c) => c[0] === 'goto' && c[2] === 'https://example.com/a'))
  assert.ok(calls.some((c) => c[0] === 'fill' && c[3] === 'Hello Demo'))
  assert.ok(calls.some((c) => c[0] === 'screenshot' && c[3].name === 'Demo.png'))
  assert.ok(calls.some((c) => c[0] === 'waitFor' && c[2].timeoutMs === 500))
})

test('runBatch：stopOnError 默认提前中止，false 时继续执行但整体 ok=false', async () => {
  const { driver, calls } = makeBatchDriver()
  const failed = await runBatch(driver, 'c1', 't1', {
    steps: [
      { op: 'goto', url: 'https://example.com/' },
      { op: 'click', target: '#boom' },
      { op: 'fill', ref: '@1', text: '不该执行' },
    ],
  })
  assert.equal(failed.ok, false)
  assert.equal(failed.failedStep, 1)
  assert.match(failed.error, /click exploded/)
  assert.equal(failed.steps.length, 2)
  assert.equal(calls.filter((c) => c[0] === 'fill').length, 0)

  const continued = await runBatch(driver, 'c1', 't1', {
    stopOnError: false,
    steps: [
      { op: 'click', target: '#boom' },
      { op: 'fill', ref: '@1', text: '继续' },
    ],
  })
  assert.equal(continued.ok, false)
  assert.equal(continued.steps.length, 2)
  assert.equal(continued.steps[0].ok, false)
  assert.equal(continued.steps[1].ok, true)
  assert.ok(calls.some((c) => c[0] === 'fill' && c[3] === '继续'))
})

test('runBatch：最多执行 50 步，sleep 上限 10000ms', async () => {
  const { driver } = makeBatchDriver()
  const steps = Array.from({ length: 55 }, () => ({ op: 'press', key: 'Tab' }))
  const out = await runBatch(driver, 'c1', 't1', { steps })
  assert.equal(out.ok, true)
  assert.equal(out.steps.length, 50)

  // 用假定时器验证 sleep 上限被夹到 10000ms，避免真实等待
  const realSetTimeout = globalThis.setTimeout
  let waited = null
  globalThis.setTimeout = (fn, ms) => { waited = ms; fn(); return { unref() {} } }
  try {
    const slept = await runBatch(driver, 'c1', 't1', { steps: [{ op: 'sleep', ms: 999999 }] })
    assert.equal(slept.ok, true)
    assert.equal(slept.steps[0].result.ms, 10000)
    assert.equal(waited, 10000)
  } finally {
    globalThis.setTimeout = realSetTimeout
  }
})
