#!/usr/bin/env node
/**
 * fxkctl —— 命令行操控 FXK MultiContainer 中的容器
 *
 *   fxkctl list                      列出容器与其中的网页
 *   fxkctl new <name> [url]          新建容器
 *   fxkctl rm <container>            删除容器
 *   fxkctl snap <container> [tab]    页面快照（ref 模型）
 *   fxkctl click <container> <ref|文字> [--force=dom] [--tab=t_xxx] [--within=css选择器]
 *                                          点击（文字会记忆；被遮罩挡住时自动改用 DOM 派发）
 *   fxkctl fill <container> <ref> <text>
 *   fxkctl press <container> <key>
 *   fxkctl goto <container> <url>
 *   fxkctl wait <container> <text>
 *   fxkctl shot <container> [out.png] [--full] [--selector=css|--text=文字] [--clip=x,y,w,h] [--scale=2] [--annotate=ann.json] [--name=01-新建客户]
 *   fxkctl annotate <png> [ann.json] [out.png]  给已有截图加框线/箭头（可反复改）
 *   fxkctl manual <container> <steps.json|-> [out] [--format=docx|pptx] [--title=<标题>]  生成操作手册
 *   fxkctl tab <container> <url> [--group <组名>]  新开网页（可归入分组，组不存在会自动建）
 *   fxkctl groups <container>        列出分组
 *   fxkctl gclose <container> <group> [keep]  删除分组（默认连组内页面一起关）
 *   fxkctl ops [n]                   最近的 N 步操作
 *   fxkctl save <name> [n]           把最近 n 步存成剧本
 *   fxkctl scripts                   列出剧本
 *   fxkctl run <container> <name> [k=v ...]  执行剧本
 *   fxkctl creds                     列出记住的账号密码（脱敏）
 *   fxkctl autologin <container>     用该容器记住的账号密码手动触发纷享自动登录
 *   fxkctl mcp                       打印 MCP 端点与 token
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 网关信息随 userData 走：Strata 为当前产品名，老机器仍可能落在 Fx Browser / FXK MultiContainer 目录。
const CANDIDATES = [
  'Library/Application Support/Strata/gateway.json',
  'Library/Application Support/Fx Browser/gateway.json',
  'Library/Application Support/FXK MultiContainer/gateway.json',
].map((p) => path.join(os.homedir(), p))
const INFO = process.env.FXK_GATEWAY_INFO ||
  CANDIDATES.find((p) => { try { return fs.existsSync(p) } catch { return false } }) ||
  CANDIDATES[0]

function info() {
  try {
    return JSON.parse(fs.readFileSync(INFO, 'utf8'))
  } catch {
    console.error('找不到网关信息，客户端是否已启动？路径：' + INFO)
    process.exit(1)
  }
}

async function call(method, p, body) {
  const { port, token } = info()
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  })
  const ct = res.headers.get('content-type') || ''
  if (ct.startsWith('image/')) return Buffer.from(await res.arrayBuffer())
  // 网关对纯文本（如 ?format=text 快照）返回 text/plain，不能当 JSON 解析
  if (ct.startsWith('text/')) {
    const text = await res.text()
    if (!res.ok) {
      console.error('HTTP', res.status, text)
      process.exit(1)
    }
    return text
  }
  const json = await res.json().catch(() => null)
  if (!res.ok) {
    console.error('HTTP', res.status, JSON.stringify(json))
    process.exit(1)
  }
  return json
}

const [cmd, ...args] = process.argv.slice(2)

/** 同时支持 --tab=<id> 与 --tab <id>，其余参数按原位置参数保留。 */
function splitTabArg(argv) {
  const positional = []
  let tab
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--tab') { tab = argv[++i]; continue }
    if (a.startsWith('--tab=')) { tab = a.slice(6); continue }
    positional.push(a)
  }
  return { positional, tab }
}

switch (cmd) {
  case 'list':
  case 'containers': {
    const r = await call('GET', '/containers')
    if (!r.containers.length) { console.log('（没有容器）'); break }
    for (const c of r.containers) {
      console.log(`${c.id}  [${c.state}]  ${c.name}`)
      for (const t of c.tabs) {
        console.log(`   ${t.id === c.activeTabId ? '▸' : ' '} ${t.id}  ${t.title || '(无标题)'}  ${t.url}`)
      }
    }
    break
  }
  case 'new': {
    const r = await call('POST', '/containers', { name: args[0], url: args[1] })
    console.log(JSON.stringify(r.container, null, 2))
    break
  }
  case 'rm': {
    await call('DELETE', `/containers/${args[0]}`)
    console.log('removed', args[0])
    break
  }
  case 'snap': {
    const { positional, tab } = splitTabArg(args.slice(1))
    const tabId = tab || positional[0]
    const q = tabId ? `?format=text&tab=${encodeURIComponent(tabId)}` : '?format=text'
    const r = await call('GET', `/containers/${args[0]}/snapshot${q}`)
    console.log(typeof r === 'string' ? r : JSON.stringify(r, null, 2))
    break
  }
  case 'click': {
    // 支持 --force=<auto|cdp|dom|jquery|react|parent-dom|keyboard>、--tab=<网页id>
    //     --within=<css选择器>：把语义文字匹配限定到该子树内。
    //     场景：列表页筛选栏与新建弹层同屏，"其他"这类短词会先命中筛选栏的同名控件
    //     （实测点到「全部业务类型」，blockedBy 才看得出来）。
    let force, tab, within
    const keep = []
    for (const a of args.slice(1)) {
      if (!a) continue
      if (a.startsWith('--force=')) force = a.slice(8)
      else if (a.startsWith('--tab=')) tab = a.slice(6)
      else if (a.startsWith('--within=')) within = a.slice(10)
      else keep.push(a)
    }
    const body = { action: 'click', ref: keep.join(' '), tab }
    if (force) body.force = force
    if (within) body.within = within
    const r = await call('POST', `/containers/${args[0]}/act`, body)
    console.log(JSON.stringify(r.result))
    break
  }
  case 'fill': {
    const { positional, tab } = splitTabArg(args.slice(1))
    const r = await call('POST', `/containers/${args[0]}/act`, { action: 'fill', ref: positional[0], text: positional.slice(1).join(' '), tab })
    console.log(JSON.stringify(r.result))
    break
  }
  case 'press': {
    const { positional, tab } = splitTabArg(args.slice(1))
    const r = await call('POST', `/containers/${args[0]}/act`, { action: 'press', key: positional[0], tab })
    console.log(JSON.stringify(r.result))
    break
  }
  case 'goto': {
    const { positional, tab } = splitTabArg(args.slice(1))
    const r = await call('POST', `/containers/${args[0]}/goto`, { url: positional[0], tab })
    console.log(JSON.stringify(r))
    break
  }
  case 'wait': {
    const { positional, tab } = splitTabArg(args.slice(1))
    const r = await call('POST', `/containers/${args[0]}/act`, { action: 'wait', text: positional[0], tab })
    console.log(JSON.stringify(r.result))
    break
  }
  case 'tabs': {
    const r = await call('GET', `/containers/${args[0]}/tabs`)
    if (!r.tabs.length) { console.log('（没有页签）'); break }
    for (const t of r.tabs) {
      console.log(`${t.id === r.activeTabId ? '▸' : ' '} ${t.id}  ${t.title || '(无标题)'}  ${t.url}`)
    }
    break
  }
  case 'tab': {
    // 默认归到绿色「Agent Auto」组；--nogroup 表示不分组
    const gi = args.indexOf('--group')
    const group = gi > 0 ? args[gi + 1] : (args.includes('--nogroup') ? '' : 'Agent Auto')
    const url = args[1]
    // 默认后台静默打开（不切走用户正在看的页面）；加 --foreground 才切过去
    const foreground = args.includes('--foreground')
    const r = await call('POST', `/containers/${args[0]}/tabs`, { url, group, foreground })
    console.log(JSON.stringify(r.tab), r.group ? '组=' + r.group.name + '(' + r.group.id + ')' : '')
    break
  }
  case 'groups': {
    const r = await call('GET', `/containers/${args[0]}/groups`)
    if (!r.groups.length) { console.log('（没有分组）'); break }
    for (const g of r.groups) console.log(`${g.id}  ${g.name.padEnd(20)} ${g.tabs.length} 页  ${g.collapsed ? '折叠' : '展开'}`)
    break
  }
  case 'gclose': {
    // 省略组名 = 清掉「Agent Auto」组（Agent 干完活的标准收尾动作）
    const gname = args[1] || 'Agent Auto'
    const r = await call('DELETE', `/containers/${args[0]}/groups/${encodeURIComponent(gname)}?closeTabs=${args[2] === 'keep' ? '0' : '1'}`)
    console.log(JSON.stringify(r))
    break
  }
  case 'shot': {
    // fxkctl shot <容器> [out.png]
    //   --full              整页
    //   --selector=<css>    只截元素    --text=<文字> 只截文字所在元素
    //   --clip=x,y,w,h      任意区域（页面坐标）
    //   --scale=2           高清倍数（写手册建议 2）
    //   --name=01-新建客户  文件名前缀
    //   --annotate=ann.json 标注文件，内容为数组，见 annotate.js 注释
    //   --tab=<页签id>
    const [container, ...rest] = args
    const o = { full: false, scale: 1, out: null, name: null, selector: null, text: null, clip: null, annotate: null, tab: null }
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]
      const val = (k) => (a.startsWith('--' + k + '=') ? a.slice(k.length + 3) : rest[++i])
      if (a === '--full') o.full = true
      else if (a.startsWith('--out')) o.out = val('out')
      else if (a.startsWith('--selector')) o.selector = val('selector')
      else if (a.startsWith('--text')) o.text = val('text')
      else if (a.startsWith('--clip')) o.clip = val('clip')
      else if (a.startsWith('--scale')) o.scale = Number(val('scale'))
      else if (a.startsWith('--name')) o.name = val('name')
      else if (a.startsWith('--tab')) o.tab = val('tab')
      else if (a.startsWith('--annotate')) { const j = JSON.parse(fs.readFileSync(val('annotate'), 'utf8')); o.annotate = Array.isArray(j) ? j : (j.annotations || []) }
      else if (!o.out) o.out = a
    }
    const body = { tab: o.tab || undefined, full: o.full, scale: o.scale, padding: 8, name: o.name || undefined }
    if (o.selector) body.selector = o.selector
    if (o.text) body.text = o.text
    if (o.clip) body.clip = o.clip
    if (o.annotate) body.annotations = o.annotate
    if (o.out) body.base64 = true
    const r = await call('POST', `/containers/${container}/screenshot`, body)
    if (!r.ok) { console.error(r.error || 'screenshot failed'); process.exit(1) }
    if (o.out) {
      fs.writeFileSync(o.out, Buffer.from(r.base64, 'base64'))
      console.log('saved', o.out, `${r.width}x${r.height}`, (r.bytes / 1024).toFixed(1) + 'KB', r.annotated ? `标注 ${r.annotations} 处` : '')
    } else {
      console.log('saved', r.path, `${r.width}x${r.height}`, (r.bytes / 1024).toFixed(1) + 'KB', r.annotated ? `标注 ${r.annotations} 处` : '')
    }
    break
  }
  case 'annotate': {
    // fxkctl annotate <png> [ann.json] [out.png]
    const [img, annFile, outArg] = args
    if (!img) { console.error('用法：fxkctl annotate <png> [ann.json] [out.png]'); process.exit(1) }
    let anns = []
    let out = outArg || null
    let src = img
    if (annFile) {
      const j = JSON.parse(fs.readFileSync(annFile, 'utf8'))
      anns = Array.isArray(j) ? j : (j.annotations || [])
      if (!Array.isArray(j) && j.image) src = j.image
    }
    const r = await call('POST', '/annotate', { image: src, annotations: anns, out })
    if (!r.ok) { console.error(r.error || 'annotate failed'); process.exit(1) }
    console.log('已出图', r.path, `${r.width}x${r.height}`, r.annotations + ' 处标注')
    break
  }
  case 'manual': {
    // fxkctl manual <容器> <steps.json|-> [out.docx] [--format=docx|pptx] [--title=..] [--subtitle=..]
    // steps.json: { title, subtitle, summary, format, steps:[{ title, desc, caption, image, shot, annotations }] }
    //   steps 里 image 可以写 "{{shot:--text=新建客户}}" 不方便，建议直接用 shot: { text: '新建客户', scale: 2 }
    const [container, file, ...rest] = args
    if (!container || !file) { console.error('用法：fxkctl manual <容器> <steps.json|-> [out] [--format=docx|pptx]'); process.exit(1) }
    const raw = file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8')
    const body = JSON.parse(raw)
    let out = null
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]
      const val = (k) => (a.startsWith('--' + k + '=') ? a.slice(k.length + 3) : rest[++i])
      if (a.startsWith('--format')) body.format = val('format')
      else if (a.startsWith('--title')) body.title = val('title')
      else if (a.startsWith('--subtitle')) body.subtitle = val('subtitle')
      else if (a.startsWith('--out')) out = val('out')
      else if (!out) out = a
    }
    if (out) body.out = out
    const r = await call('POST', `/containers/${container}/manual`, body)
    if (!r.ok) { console.error(r.error || 'manual failed'); process.exit(1) }
    console.log('已生成', r.format === 'pptx' ? 'PPT' : 'Word', r.path)
    console.log(`${r.steps} 步 / ${r.images} 张图 / ${(r.bytes / 1024).toFixed(1)}KB / ${r.ms}ms`)
    break
  }
  case 'scripts': {
    const r = await call('GET', '/scripts')
    if (!r.scripts.length) { console.log('（没有剧本）'); break }
    for (const s of r.scripts) console.log(`${s.name.padEnd(20)} ${s.steps} 步   跑了 ${s.runs || 0} 次`)
    break
  }
  case 'ops': {
    const r = await call('GET', '/recent-ops?n=' + (args[0] || 20))
    r.ops.forEach((o, i) => console.log(`${i + 1}. ${o.op} ${o.target}${o.value !== undefined ? ' = ' + o.value : ''}`))
    break
  }
  case 'save': {
    const code = `(async()=>{${''}}`
    // 直接调 MCP 的 save_script 不方便，这里走 REST：先取 ops 再 POST /scripts
    const ops = await call('GET', '/recent-ops?n=' + (args[1] || 10))
    const steps = ops.ops.map((o) => o.op === 'fill'
      ? { op: 'fill', target: o.target, value: o.value ?? '' }
      : o.op === 'click' ? { op: 'click', target: o.target } : { op: o.op, target: o.target })
    const r = await call('POST', '/scripts', { name: args[0], steps })
    console.log('已保存剧本', args[0], steps.length, '步')
    break
  }
  case 'run': {
    const [container, name, ...rest] = args
    const kv = {}
    for (const item of rest) {
      const i = item.indexOf('=')
      if (i > 0) kv[item.slice(0, i)] = item.slice(i + 1)
    }
    const r = await call('POST', `/containers/${container}/run`, { name, args: kv })
    if (!r.ok) { console.error(r.error); process.exit(1) }
    r.results.forEach((x) => console.log(`${x.step}. ${x.op} ${x.target} → ${x.ok ? 'ok' : 'FAILED'}`))
    break
  }
  case 'cert': {
    const [container, ...rest] = args
    if (rest[0] === '--set') {
      const cert = rest.slice(1).join(' ')
      const r = await call('POST', `/containers/${container}/certificate`, { certificate: cert })
      console.log('已保存:', container, 'configured=', r.configured)
      break
    }
    if (rest[0] === '--clear') {
      await call('POST', `/containers/${container}/certificate`, { certificate: '' })
      console.log('已清除')
      break
    }
    const st = await call('GET', `/containers/${container}/certificate`)
    if (!st.configured) { console.log('未配置开发者证书'); break }
    const rv = await call('POST', `/containers/${container}/certificate`, { reveal: true })
    console.log(rv.certificate)
    break
  }
  case 'creds': {
    // 列出记住的账号密码（不含密码明文，只给 host / 账号 / 账套 / 绑定容器）
    const r = await call('GET', '/credentials')
    if (!r.credentials.length) { console.log('（没有记住的账号）'); break }
    for (const c of r.credentials) {
      console.log(`${c.id}  ${c.host}  ${c.username || c.account}  账套=${c.enterprise || '-'}  容器=${c.containerName || c.containerId || '-'}  模式=${c.mode}  更新=${new Date(c.updatedAt).toLocaleString()}`)
    }
    break
  }
  case 'autologin': {
    // 手动触发某个容器的纷享自动登录（用该容器记住的账号密码）
    const container = args[0]
    const r = await call('POST', '/credentials/autologin', { container })
    console.log(JSON.stringify(r.result ?? r, null, 2))
    break
  }
  case 'mcp': {
    const i = info()
    console.log(JSON.stringify({ url: `http://127.0.0.1:${i.port}/mcp`, token: i.token }, null, 2))
    break
  }
  default:
    console.log('用法：fxkctl <list|containers|tabs|new|rm|snap|click|fill|press|goto|wait|tab|shot|creds|autologin|mcp> ...')
}
