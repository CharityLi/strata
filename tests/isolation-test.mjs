import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const INFO = path.join(os.homedir(), 'Library/Application Support/FXK MultiContainer/gateway.json')
const { port, token } = JSON.parse(fs.readFileSync(INFO, 'utf8'))
const BASE = `http://127.0.0.1:${port}`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function api(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: body ? JSON.stringify(body) : undefined,
  })
  const ct = res.headers.get('content-type') || ''
  if (ct.includes('application/json')) {
    const j = await res.json()
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + JSON.stringify(j))
    return j
  }
  return res.text()
}

function findRef(snap, pred) {
  return snap.elements.find(pred)
}

const results = []
function check(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? '  — ' + detail : ''}`)
}

// 清理本测试的历史残留（只删测试自己建的容器，绝不碰用户真实容器）
try {
  const pre = await api('GET', '/containers')
  for (const c of pre.containers) {
    if (/^(测试A|测试B|isolation)/.test(c.name || '')) await api('DELETE', `/containers/${c.id}?force=1`)
  }
} catch {}

const URL = 'http://127.0.0.1:8899/isolation.html'

// 1. 创建两个容器
const A = (await api('POST', '/containers', { name: '测试A', url: URL })).container
const B = (await api('POST', '/containers', { name: '测试B', url: URL })).container
await sleep(2500)

check('两个容器已创建且 partition 不同', A.partition !== B.partition, A.partition + ' vs ' + B.partition)

// 2. A 写入值
let snapA = await api('GET', `/containers/${A.id}/snapshot`)
check('A 页面已加载（能拿到快照）', snapA.url.includes('isolation.html'), snapA.url)

const inputA = findRef(snapA, (e) => e.tag === 'input' && /输入一个值/.test(e.name))
const btnA = findRef(snapA, (e) => e.tag === 'button' && /写入/.test(e.name))
const incA = findRef(snapA, (e) => e.tag === 'button' && /\+1/.test(e.name))
check('快照能定位输入框/按钮', !!inputA && !!btnA && !!incA, `input=${inputA?.ref} set=${btnA?.ref} inc=${incA?.ref}`)

await api('POST', `/containers/${A.id}/act`, { action: 'fill', ref: inputA.ref, text: 'AAA-FROM-CONTAINER-A' })
await api('POST', `/containers/${A.id}/act`, { action: 'click', ref: btnA.ref })
await sleep(400)

snapA = await api('GET', `/containers/${A.id}/snapshot`)
const statusOf = (snap) => snap.elements.filter((e) => e.role === 'status').map((e) => e.name)
check('A 写入后 cookie / localStorage 生效', statusOf(snapA).slice(0, 2).every((v) => v.includes('AAA-FROM-CONTAINER-A')), statusOf(snapA).join(' | '))

// 3. 交互验证：点击 +1 三次
for (let i = 0; i < 3; i++) await api('POST', `/containers/${A.id}/act`, { action: 'click', ref: incA.ref })
await sleep(300)
const hitsSnap = await api('GET', `/containers/${A.id}/snapshot`)
const hit = statusOf(hitsSnap)[2]
check('真实鼠标点击生效（+1 三次 → 3）', hit === '3', 'hits=' + (hit ?? 'n/a'))

// 4. B 必须看不到 A 的 cookie
const snapB0 = await api('GET', `/containers/${B.id}/snapshot`)
const bLeak = JSON.stringify(snapB0).includes('AAA-FROM-CONTAINER-A')
check('B 看不到 A 的 cookie / localStorage', !bLeak)

// 5. B 写入自己的值
const inputB = findRef(snapB0, (e) => e.tag === 'input' && /输入一个值/.test(e.name))
const btnB = findRef(snapB0, (e) => e.tag === 'button' && /写入/.test(e.name))
await api('POST', `/containers/${B.id}/act`, { action: 'fill', ref: inputB.ref, text: 'BBB-FROM-CONTAINER-B' })
await api('POST', `/containers/${B.id}/act`, { action: 'click', ref: btnB.ref })
await sleep(400)

// 6. A 重新加载后仍然是自己的值
await api('POST', `/containers/${A.id}/goto`, { url: URL })
await sleep(1500)
const snapA2 = await api('GET', `/containers/${A.id}/snapshot`)
const aStill = JSON.stringify(snapA2).includes('AAA-FROM-CONTAINER-A')
const aPoisoned = JSON.stringify(snapA2).includes('BBB-FROM-CONTAINER-B')
check('A 重载后仍是 A 的值', aStill && !aPoisoned)

const snapB2 = await api('GET', `/containers/${B.id}/snapshot`)
check('B 重载后仍是 B 的值', JSON.stringify(snapB2).includes('BBB-FROM-CONTAINER-B'))

// 7. 截图
const shotRes = await fetch(`${BASE}/containers/${A.id}/screenshot?format=base64`, { headers: { authorization: 'Bearer ' + token } })
const png = await shotRes.json().catch(() => ({}))
check('截图可用', typeof png.base64 === 'string' && png.base64.length > 1000, `${png.base64?.length || 0} b64 chars ${png.error ? '| ' + png.error : ''}`)

// 8. MCP 握手
const mcpInit = await api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
check('MCP initialize 正常', mcpInit.result?.serverInfo?.name === 'fxk-multicontainer')
const mcpTools = await api('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
check('MCP tools/list 返回工具', (mcpTools.result?.tools?.length || 0) >= 8, (mcpTools.result?.tools || []).map((t) => t.name).join(','))
const mcpCall = await api('POST', '/mcp', {
  jsonrpc: '2.0', id: 3, method: 'tools/call',
  params: { name: 'list_containers', arguments: {} },
})
check('MCP tools/call 可执行', (mcpCall.result?.content?.[0]?.text || '').includes(A.id))

// 清理
await api('DELETE', `/containers/${A.id}?force=1`)
await api('DELETE', `/containers/${B.id}?force=1`)

const pass = results.filter((r) => r.ok).length
console.log(`\n=== ${pass}/${results.length} 通过 ===`)
process.exit(pass === results.length ? 0 : 1)
