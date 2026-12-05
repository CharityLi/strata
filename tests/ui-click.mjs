import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const INFO = path.join(os.homedir(), 'Library/Application Support/FXK MultiContainer/gateway.json')
const { port, token } = JSON.parse(fs.readFileSync(INFO, 'utf8'))
const BASE = 'http://127.0.0.1:' + port
const api = async (m, p, b) => {
  const res = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: b ? JSON.stringify(b) : undefined })
  return res.json()
}
const st = await api('GET', '/containers')
const c = st.containers[0]
console.log('初始: activeId=', st.activeId, ' activeTab=', c?.activeTabId, ' tabs=', c?.tabs.map((t) => t.id))

let r1 = await api('POST', '/debug/ui-click', { selector: '.tab-item', index: 0 })
console.log('点击第 1 个网页 ->', JSON.stringify(r1))
let r2 = await api('POST', '/debug/ui-click', { selector: '.tab-item', index: 1 })
console.log('点击第 2 个网页 ->', JSON.stringify(r2))
let r3 = await api('POST', '/debug/ui-click', { selector: '.cchip', index: 0 })
console.log('点击容器 chip ->', JSON.stringify(r3))
