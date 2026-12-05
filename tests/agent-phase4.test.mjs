import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLI = path.join(ROOT, 'bin', 'strata.mjs')
const BRIDGE = path.join(ROOT, 'bin', 'strata-mcp-bridge.mjs')
const read = (p) => fs.readFileSync(p, 'utf8')

test('strata.mjs --help：exit 0，覆盖全量命令并说明 Strata 网关优先寻址', () => {
  const r = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const out = r.stdout
  for (const cmd of [
    'health', 'containers', 'list', 'new', 'rm', 'region', 'tabs', 'tab', 'close-group',
    'snap', 'text', 'goto', 'click', 'fill', 'press', 'hover', 'scroll', 'select', 'upload',
    'back', 'forward', 'reload', 'wait', 'batch', 'eval', 'diag', 'shot',
  ]) {
    assert.match(out, new RegExp(`\\b${cmd}\\b`), `帮助里缺少命令 ${cmd}`)
  }
  assert.ok(out.includes('Strata/gateway.json'), '帮助里应说明 Strata/gateway.json 优先')
  assert.ok(out.includes('STRATA_GATEWAY_INFO'))
  assert.ok(out.includes('x-fxk-agent'))

  const src = read(CLI)
  assert.match(src, /process\.env\.STRATA_GATEWAY_INFO \|\| process\.env\.FXK_GATEWAY_INFO/)
  assert.ok(
    src.indexOf("Library/Application Support/Strata/gateway.json") <
    src.indexOf("Library/Application Support/Fx Browser/gateway.json"),
    'Strata 网关路径应优先于旧产品目录',
  )
  assert.match(src, /'x-fxk-agent':\s*process\.env\.STRATA_AGENT \|\| 'strata-cli'/)
})

function startMockGateway() {
  const requests = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      let body = null
      try { body = JSON.parse(raw) } catch {}
      requests.push({ method: req.method, url: req.url, headers: req.headers, body, raw })

      if (body?.method === 'notifications/initialized') {
        res.writeHead(202)
        res.end()
        return
      }
      let result = {}
      if (body?.method === 'initialize') {
        result = {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'phase4-mock', version: '1.0.0' },
        }
      } else if (body?.method === 'tools/list') {
        result = { tools: [{ name: 'ping', description: 'mock' }] }
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body?.id, result }))
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, requests, port: server.address().port })
    })
  })
}

function runBridge({ infoPath, agent, input }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BRIDGE], {
      env: { ...process.env, STRATA_GATEWAY_INFO: infoPath, STRATA_AGENT: agent },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('bridge 超时未退出'))
    }, 10000)
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal, stdout, stderr, lines: stdout.split('\n').filter((x) => x.trim()) })
    })
    child.stdin.end(input)
  })
}

async function closedPort() {
  const server = http.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}

test('strata-mcp-bridge：initialize / tools/list / notifications/initialized 与请求头透传', async (t) => {
  const mock = await startMockGateway()
  t.after(() => new Promise((resolve) => mock.server.close(resolve)))

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-phase4-live-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const infoPath = path.join(dir, 'gateway.json')
  fs.writeFileSync(infoPath, JSON.stringify({ port: mock.port, token: 'phase4-test-token' }))

  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
  ]
  // 故意插入空行，验证桥会忽略空行且通知不产生 stdout 输出
  const input = '\n' + messages.map((m) => JSON.stringify(m)).join('\n\n') + '\n'

  const r = await runBridge({ infoPath, agent: 'phase4-test-agent', input })
  assert.equal(r.code, 0, r.stderr)

  const lines = r.lines.map((line) => JSON.parse(line))
  assert.equal(lines.length, 2, `通知不应输出响应，实际 stdout：${r.stdout}`)
  assert.deepEqual(lines.map((x) => x.id), [1, 2])
  assert.equal(lines[0].result.serverInfo.name, 'phase4-mock')
  assert.deepEqual(lines[1].result.tools.map((x) => x.name), ['ping'])

  assert.equal(mock.requests.length, 3)
  assert.deepEqual(mock.requests.map((x) => x.body.method), [
    'initialize', 'tools/list', 'notifications/initialized',
  ])
  for (const req of mock.requests) {
    assert.equal(req.method, 'POST')
    assert.equal(req.url, '/mcp')
    assert.equal(req.headers.authorization, 'Bearer phase4-test-token')
    assert.equal(req.headers['x-fxk-agent'], 'phase4-test-agent')
    assert.match(req.headers['content-type'], /application\/json/)
  }
})

test('strata-mcp-bridge：网关离线时返回 JSON-RPC -32001，进程不崩溃', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-phase4-offline-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const infoPath = path.join(dir, 'gateway.json')
  fs.writeFileSync(infoPath, JSON.stringify({ port: await closedPort(), token: 'offline-token' }))

  const input = [
    JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'initialize', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
  ].join('\n') + '\n'

  const r = await runBridge({ infoPath, agent: 'phase4-offline-agent', input })
  assert.equal(r.code, 0, `桥进程不应崩溃：${r.stderr}`)
  assert.equal(r.lines.length, 1, '通知不应输出响应')

  const reply = JSON.parse(r.lines[0])
  assert.equal(reply.jsonrpc, '2.0')
  assert.equal(reply.id, 7)
  assert.equal(reply.error.code, -32001)
  assert.ok(reply.error.message.includes('Strata 未启动或本地网关不可达'), reply.error.message)
  assert.ok(reply.error.message.includes('Strata.app'), reply.error.message)
})

test('strata-mcp-bridge 源码：每行动态读取网关信息，token 不写死', () => {
  const src = read(BRIDGE)
  assert.match(src, /async function handleLine/)
  assert.match(src, /info = readGatewayInfo\(\)/)
  assert.match(src, /res\.status === 202/)
  assert.match(src, /-32001/)
  assert.match(src, /process\.env\.STRATA_AGENT \|\| 'strata-mcp'/)
})
