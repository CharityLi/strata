import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { TOOLS } from '../src/main/agent/gateway/tools.js'

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
const driverSrc = read('../src/main/agent/driver.js')
const gatewaySrc = read('../src/main/agent/gateway.js')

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

test('driver Phase3B：导入 3A 模块并新增通用原语方法', () => {
  assert.match(driverSrc, /import\s*\{\s*captureAxSnapshot,\s*formatAxSnapshot,\s*resolveAxNodeBox,\s*extractPageText\s*\}\s*from\s*'\.\/ax-snapshot\.js'/)
  assert.match(driverSrc, /import\s*\{\s*attachDiagnostics,\s*getDiagnostics,\s*setDialogPolicy\s*\}\s*from\s*'\.\/diagnostics\.js'/)
  assert.match(driverSrc, /import\s*\{\s*runBatch\s*\}\s*from\s*'\.\/batch\.js'/)

  for (const sig of [
    'async text(', 'async hover(', 'async scroll(', 'async select(', 'async upload(',
    'async navigateHistory(', 'async diagnostics(', 'async batch(',
  ]) {
    assert.ok(driverSrc.includes(sig), `缺少方法 ${sig}`)
  }
  assert.match(driverSrc, /runBatch\(this, id, tabId, spec\)/)
  assert.match(driverSrc, /attachDiagnostics\(wc\)/)
  assert.match(driverSrc, /getDiagnostics\(wc, \{ clear \}\)/)
  assert.match(driverSrc, /setDialogPolicy\(wc, dialogPolicy\)/)
})

test('driver.click/fill：@N 无障碍树引用走 AX 解析 + CDP，不破坏 eN 旧路径', () => {
  const click = extractBlock(driverSrc, 'async click(')
  assert.match(click, /\/\^@\\d\+\$\/\.test/)
  assert.ok(click.includes('resolveAxNodeBox(this, wc, ref)'))
  assert.ok(click.includes('pressAt(wc, box, ref)'))
  assert.ok(click.includes("via = 'ax-cdp'"))
  assert.ok(click.includes("via = 'ax-dom'"))
  assert.ok(click.includes('backendNodeId: box.backendNodeId'))
  assert.ok(click.includes("const isRef = /^e\\d+$/"))
  assert.ok(click.includes('locateByText'))

  const fill = extractBlock(driverSrc, 'async fill(')
  assert.match(fill, /\/\^@\\d\+\$\/\.test/)
  assert.ok(fill.includes('resolveAxNodeBox(this, wc, ref)'))
  assert.ok(fill.includes('DOM.resolveNode'))
  assert.ok(fill.includes('Runtime.callFunctionOn'))
  assert.ok(fill.includes("'Input.insertText'"))
  assert.ok(fill.includes('DOM.focus'))
  assert.ok(fill.includes('verified'))
  assert.ok(fill.includes('backendNodeId'))
  assert.ok(fill.includes("const isRef = /^e\\d+$/"))
})

test('driver.snapshot/format：mode=ax|text|dom，默认 dom，ax 不可用时回落', () => {
  const snap = extractBlock(driverSrc, 'async snapshot(')
  assert.ok(snap.includes("opts.mode || 'dom'"))
  assert.ok(snap.includes("mode === 'ax'"))
  assert.ok(snap.includes('captureAxSnapshot(this, wc, opts)'))
  assert.ok(snap.includes("mode === 'text'"))
  assert.ok(snap.includes('extractPageText(this, wc, opts)'))
  assert.ok(snap.includes('return this.js(id, tabId'))
  assert.ok(snap.includes('catch'))
  assert.ok(snap.includes('平稳回落'))

  const format = extractBlock(driverSrc, 'format(data, c, t)')
  assert.ok(format.includes("data?.mode === 'ax'"))
  assert.ok(format.includes('formatAxSnapshot(data'))
  assert.ok(format.includes('containerName: c?.name'))
  assert.ok(format.includes("data?.mode === 'text'"))
  assert.ok(format.includes('String(data.text || \'\')'))
  assert.ok(format.includes('for (const e of data.elements)'))
})

test('driver.cdp：attach 后自动挂诊断并静默 enable Page/Network，地区覆写时跳过', () => {
  const cdp = extractBlock(driverSrc, 'async cdp(')
  assert.ok(cdp.includes('attachDiagnostics(wc)'))
  assert.ok(cdp.includes("'Page.enable'"))
  assert.ok(cdp.includes("'Network.enable'"))
  assert.ok(cdp.includes('__fxkRegionId'))
  assert.ok(cdp.includes('.catch(() => {})'))
})

test('driver.navigateHistory 行为：back/forward 优先 navigationHistory，reload 兼容旧 API', async () => {
  const factory = new Function(`return ({ ${extractBlock(driverSrc, 'async navigateHistory(')} })`)
  const { navigateHistory } = factory()
  const self = {
    withLock: async (id, fn) => fn(),
    resolveReady: async () => ({ wc: self.wc }),
    wc: null,
  }

  const calls = []
  self.wc = {
    navigationHistory: {
      goBack() { calls.push('back'); return Promise.resolve() },
      goForward() { calls.push('forward'); return Promise.resolve() },
    },
    reload() { calls.push('reload') },
    getURL: () => 'https://example.com/after',
  }
  assert.deepEqual(await navigateHistory.call(self, 'c1', 't1', 'back'), {
    ok: true, dir: 'back', url: 'https://example.com/after',
  })
  assert.deepEqual(await navigateHistory.call(self, 'c1', 't1', 'forward'), {
    ok: true, dir: 'forward', url: 'https://example.com/after',
  })
  assert.deepEqual(await navigateHistory.call(self, 'c1', 't1', 'reload'), {
    ok: true, dir: 'reload', url: 'https://example.com/after',
  })
  assert.deepEqual(calls, ['back', 'forward', 'reload'])

  // Electron 旧版只有 wc.goBack/goForward
  const legacy = {
    goBack() { calls.push('legacy-back') },
    goForward() { calls.push('legacy-forward') },
    getURL: () => 'https://example.com/legacy',
  }
  self.wc = legacy
  await navigateHistory.call(self, 'c1', 't1', 'back')
  await navigateHistory.call(self, 'c1', 't1', 'forward')
  assert.deepEqual(calls.slice(-2), ['legacy-back', 'legacy-forward'])
  await assert.rejects(() => navigateHistory.call(self, 'c1', 't1', 'sideways'), /未知导航方向/)
})

test('driver.select 行为：兼容两种参数顺序并返回 value/label', async () => {
  const factory = new Function(`return ({ ${extractBlock(driverSrc, 'async select(')} })`)
  const { select } = factory()
  const calls = []
  const self = {
    withLock: async (id, fn) => fn(),
    resolveReady: async () => ({ wc: {} }),
    _targetSelector: async (id, tab, ref) => `[data-fxk-ref="${ref}"]`,
    record: (...args) => calls.push(args),
    js: async (id, tab, code) => {
      calls.push(['js', code])
      return { ok: true, value: 'v1', label: '选项一' }
    },
  }
  const out = await select.call(self, 'c1', 'e3', { value: 'v1', label: '选项一' }, 't1')
  assert.deepEqual(out, { ok: true, value: 'v1', label: '选项一' })
  assert.ok(calls.some((c) => c[0] === 'js' && String(c[1]).includes('new Event(\'input\'')))

  // batch.js 的旧调用顺序：select(id, ref, tabId, opts)
  const out2 = await select.call(self, 'c1', 'e3', 't1', { value: 'v2' })
  assert.deepEqual(out2, { ok: true, value: 'v1', label: '选项一' })
})

test('gateway：新增 /text、/batch、/diagnostics 路由与 snapshot mode/max/format', () => {
  assert.match(gatewaySrc, /rest === 'snapshot' && method === 'GET'/)
  assert.match(gatewaySrc, /url\.searchParams\.get\('mode'\)/)
  assert.match(gatewaySrc, /url\.searchParams\.get\('max'\)/)
  assert.match(gatewaySrc, /url\.searchParams\.get\('format'\) === 'text'/)
  assert.match(gatewaySrc, /driver\.snapshot\(id, tab, opts\)/)

  assert.match(gatewaySrc, /rest === 'text' && method === 'GET'/)
  assert.match(gatewaySrc, /driver\.text\(id, tab, \{ maxChars \}\)/)
  assert.match(gatewaySrc, /send\(res, 200, \{ ok: true, \.\.\.data \}\)/)

  assert.match(gatewaySrc, /rest === 'batch' && method === 'POST'/)
  assert.match(gatewaySrc, /driver\.batch\(id, b\.tab, b\)/)
  assert.match(gatewaySrc, /touchAgent\(id, b\.tab \|\| c\.activeTabId, 'batch'/)
  assert.match(gatewaySrc, /action: 'batch'/)

  assert.match(gatewaySrc, /rest === 'diagnostics'/)
  assert.match(gatewaySrc, /driver\.diagnostics\(id, tab, \{ clear \}\)/)
  assert.match(gatewaySrc, /driver\.diagnostics\(id, b\.tab \|\| tab, \{/)
  assert.match(gatewaySrc, /dialogPolicy: b\.dialogPolicy/)
})

test('gateway /act：新增 hover/scroll/select/upload/back/forward/reload/text，wait 全字段透传', () => {
  const act = extractBlock(gatewaySrc, "if (rest === 'act' && method === 'POST')")
  for (const action of ['hover', 'scroll', 'select', 'upload', 'back', 'forward', 'reload', 'text']) {
    assert.ok(act.includes(`b.action === '${action}'`) || act.includes(`b.action === '${action}' ||`), `缺少动作 ${action}`)
  }
  assert.ok(act.includes('driver.hover(id, b.ref, b.tab'))
  assert.ok(act.includes('driver.scroll(id, b.tab, {'))
  assert.ok(act.includes('driver.select(id, b.ref, { value: b.value, label: b.label, hud }, b.tab)'))
  assert.ok(act.includes('driver.upload(id, b.ref, b.files, b.tab'))
  assert.ok(act.includes('driver.navigateHistory(id, b.tab, b.action'))
  assert.ok(act.includes('driver.text(id, b.tab, { maxChars: b.maxChars || b.max'))
  assert.ok(act.includes('text: b.text, selector: b.selector, url: b.url, ref: b.ref, timeoutMs: b.timeoutMs'))
})

test('MCP 工具清单：snapshot mode、wait_for 新字段与 Phase3B 新工具', () => {
  const names = new Set(TOOLS.map((t) => t.name))
  for (const name of [
    'run_batch', 'page_text', 'hover', 'scroll', 'select_option', 'upload_files',
    'navigate_history', 'diagnostics', 'create_container',
  ]) {
    assert.ok(names.has(name), `缺少 MCP 工具 ${name}`)
  }

  const snap = TOOLS.find((t) => t.name === 'snapshot')
  assert.deepEqual(snap.inputSchema.properties.mode.enum, ['ax', 'text', 'dom'])
  assert.ok(snap.description.includes('ax'))
  assert.ok(snap.description.includes('text'))

  const wait = TOOLS.find((t) => t.name === 'wait_for')
  for (const key of ['text', 'selector', 'url', 'ref', 'timeoutMs']) {
    assert.ok(wait.inputSchema.properties[key], `wait_for 缺少 ${key}`)
  }
  assert.deepEqual(wait.inputSchema.required, ['container'])

  const create = TOOLS.find((t) => t.name === 'create_container')
  for (const key of ['name', 'url', 'region', 'ephemeral']) {
    assert.ok(create.inputSchema.properties[key], `create_container 缺少 ${key}`)
  }

  // handleMcp 必须为每个新工具接线
  for (const name of [
    'run_batch', 'page_text', 'hover', 'scroll', 'select_option', 'upload_files',
    'navigate_history', 'diagnostics', 'create_container',
  ]) {
    assert.ok(gatewaySrc.includes(`case '${name}'`), `handleMcp 未接线 ${name}`)
  }
  assert.ok(gatewaySrc.includes('driver.batch(a.container, a.tab, {'))
  assert.ok(gatewaySrc.includes('driver.text(a.container, a.tab, { maxChars:'))
  assert.ok(gatewaySrc.includes('driver.select(a.container, a.ref, { value: a.value, label: a.label }, a.tab)'))
  assert.ok(gatewaySrc.includes('driver.upload(a.container, a.ref, a.files, a.tab)'))
  assert.ok(gatewaySrc.includes('driver.navigateHistory(a.container, a.tab, a.dir)'))
  assert.ok(gatewaySrc.includes('manager.createContainer({ name: a.name, url: a.url, region: a.region, ephemeral: a.ephemeral })'))
})
