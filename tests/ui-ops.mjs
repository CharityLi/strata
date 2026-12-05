import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const INFO = path.join(os.homedir(), 'Library/Application Support/FXK MultiContainer/gateway.json')
const { port, token } = JSON.parse(fs.readFileSync(INFO, 'utf8'))
const BASE = 'http://127.0.0.1:' + port
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const api = async (m, p, b) => {
  const res = await fetch(BASE + p, {
    method: m,
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: b ? JSON.stringify(b) : undefined,
  })
  return res.json()
}

let allOk = true
const check = (label, layout) => {
  const active = layout.views.filter((v) => v.active)
  const offscreen = layout.views.filter((v) => !v.active)
  const activeOk = active.length === 1 &&
    active[0].bounds.x >= 236 && active[0].bounds.y >= 90 &&
    active[0].bounds.x + active[0].bounds.width <= layout.window.width &&
    active[0].bounds.y + active[0].bounds.height <= layout.window.height
  const offOk = offscreen.every((v) => v.bounds.x < 0 || v.bounds.y < 0)
  const ok = activeOk && offOk
  allOk = allOk && ok
  console.log(`${ok ? '✅' : '❌'} ${label}  active=${active.map((v) => v.tab + '@' + [v.bounds.x, v.bounds.y, v.bounds.width, v.bounds.height]).join(',')}  offscreen=${offscreen.length}`)
  return ok
}

const state = await api('GET', '/containers')
const c = state.containers[0]
if (!c) { console.log('没有容器'); process.exit(0) }
console.log('容器:', c.id, c.name, '| tabs:', c.tabs.map((t) => t.id).join(', '))

check('初始', await api('GET', '/debug/layout'))
for (const t of [...c.tabs].reverse()) {
  await api('POST', `/containers/${c.id}/tabs/${t.id}/activate`)
  await sleep(800)
  check('切到 ' + t.id, await api('GET', '/debug/layout'))
}
await api('POST', `/containers/${c.id}/activate`)
await sleep(700)
check('点击容器 chip', await api('GET', '/debug/layout'))

const nt = await api('POST', `/containers/${c.id}/tabs`, { url: 'http://127.0.0.1:8899/isolation.html' })
await sleep(1800)
check('新开网页', await api('GET', '/debug/layout'))
await api('DELETE', `/containers/${c.id}/tabs/${nt.tab.id}`)
await sleep(800)
check('关闭网页', await api('GET', '/debug/layout'))

// 极端：直接把窗口缩到最小允许尺寸再放开
await api('POST', '/debug/window', { action: 'setSize', width: 1080, height: 680 })
await sleep(700)
check('窗口 1080x680', await api('GET', '/debug/layout'))
await api('POST', '/debug/window', { action: 'setSize', width: 1480, height: 940 })
await sleep(700)
check('窗口恢复 1480x940', await api('GET', '/debug/layout'))

console.log(allOk ? '\nALL OK' : '\nLAYOUT BROKEN')
