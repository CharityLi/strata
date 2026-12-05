import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const INFO = path.join(os.homedir(), 'Library/Application Support/FXK MultiContainer/gateway.json')
const { port, token } = JSON.parse(fs.readFileSync(INFO, 'utf8'))
const BASE = 'http://127.0.0.1:' + port
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const api = async (m, p, b) => {
  const res = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: b ? JSON.stringify(b) : undefined })
  return res.json()
}
let ok = true
const check = (label, cond, detail = '') => { ok = ok && cond; console.log((cond ? '✅' : '❌') + ' ' + label + (detail ? '  — ' + detail : '')) }

const URL_ = 'http://127.0.0.1:8899/isolation.html'
const A = (await api('POST', '/containers', { name: 'WV-A', url: URL_ })).container
const B = (await api('POST', '/containers', { name: 'WV-B', url: URL_ })).container
await sleep(3500)

check('两个容器 partition 不同', A.partition !== B.partition, A.partition + ' / ' + B.partition)

let snap = await api('GET', '/containers/' + A.id + '/snapshot')
check('A 快照可读', String(snap.url || '').includes('isolation.html'), snap.url)

const input = snap.elements.find((e) => e.tag === 'input')
const setBtn = snap.elements.find((e) => e.tag === 'button' && /写入/.test(e.name))
const incBtn = snap.elements.find((e) => e.tag === 'button' && /\+1/.test(e.name))
check('快照能定位元素', !!input && !!setBtn && !!incBtn, `${input?.ref}/${setBtn?.ref}/${incBtn?.ref}`)

await api('POST', `/containers/${A.id}/act`, { action: 'fill', ref: input.ref, text: 'WV-AAA' })
await api('POST', `/containers/${A.id}/act`, { action: 'click', ref: setBtn.ref })
for (let i = 0; i < 3; i++) await api('POST', `/containers/${A.id}/act`, { action: 'click', ref: incBtn.ref })
await sleep(600)

snap = await api('GET', '/containers/' + A.id + '/snapshot')
const status = snap.elements.filter((e) => e.role === 'status').map((e) => e.name)
check('A 写入 cookie/localStorage 生效', status.slice(0, 2).every((v) => String(v).includes('WV-AAA')), status.join(' | '))
check('真实点击生效（+1 三次=3）', status[2] === '3', 'hits=' + status[2])

const snapB = await api('GET', '/containers/' + B.id + '/snapshot')
check('B 看不到 A 的 cookie', !JSON.stringify(snapB).includes('WV-AAA'))

// 截图
const shot = await api('GET', `/containers/${A.id}/screenshot?format=base64`)
check('截图可用', typeof shot.base64 === 'string' && shot.base64.length > 1000, (shot.base64?.length || 0) + ' b64')

// 切换网页
await api('POST', `/containers/${A.id}/tabs`, { url: 'https://example.com' })
await sleep(2500)
const st = await api('GET', '/containers')
const ca = st.containers.find((c) => c.id === A.id)
check('新开网页并切换', ca.tabs.length === 2 && ca.activeTabId === ca.tabs[1].id)

await api('DELETE', '/containers/' + A.id)
await api('DELETE', '/containers/' + B.id)
console.log(ok ? '\nALL OK' : '\nFAILED')
