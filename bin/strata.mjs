#!/usr/bin/env node
/**
 * strata —— Strata 多容器浏览器通用命令行
 *
 * 网关发现顺序：
 *   1. STRATA_GATEWAY_INFO / FXK_GATEWAY_INFO 环境变量
 *   2. ~/Library/Application Support/Strata/gateway.json
 *   3. ~/Library/Application Support/Fx Browser/gateway.json
 *   4. ~/Library/Application Support/FXK MultiContainer/gateway.json
 *
 * 每次请求都会自动携带 Authorization: Bearer <token> 与
 * x-fxk-agent: <STRATA_AGENT || 'strata-cli'>，让 Strata 壳层原生接管条
 * 准确显示当前操作者身份。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CANDIDATES = [
  'Library/Application Support/Strata/gateway.json',
  'Library/Application Support/Fx Browser/gateway.json',
  'Library/Application Support/FXK MultiContainer/gateway.json',
].map((p) => path.join(os.homedir(), p))

const HELP = `Strata 通用命令行（strata）

用法：
  strata <命令> [参数...] [--tab <id>] [--json]

网关发现（按优先级）：
  1. STRATA_GATEWAY_INFO 或 FXK_GATEWAY_INFO 环境变量
  2. ~/Library/Application Support/Strata/gateway.json
  3. ~/Library/Application Support/Fx Browser/gateway.json
  4. ~/Library/Application Support/FXK MultiContainer/gateway.json

操作者身份：
  每个请求自动附带 x-fxk-agent: \${STRATA_AGENT || 'strata-cli'}
  需要区分多个 Agent 时，启动前设置 STRATA_AGENT=<名字> 即可。

通用选项：
  --tab <id> / --tab=<id>   指定页签
  --json                    输出网关返回的原始 JSON
  -h, --help                显示本帮助

容器与页签：
  health                                    探活 GET /health
  containers | list                         列出容器（含 region 徽标、ephemeral 标记、页签）
  new <name> [url] [--region=<id>] [--ephemeral] [--proxy=<url>] [--foreground]
                                            新建容器 POST /containers
  rm <container> [--force]                  删除容器 DELETE /containers/:id
  region <container> <regionId|default>     设置地区环境 POST /containers/:id/region
  tabs <container>                          列出页签 GET /containers/:id/tabs
  tab <container> <url> [--group=<name>|--nogroup] [--foreground]
                                            新开页签（默认归入 Agent Auto 组）
  close-group <container> [group] [--keep]  关闭分组（默认 Agent Auto；--keep 只解散不关页签）

页面操作：
  snap <container> [--mode=ax|text|dom] [--max=250] [--tab=<id>]
                                            页面快照，默认 mode=ax
  text <container> [--max=12000] [--tab=<id>]
                                            提取正文 GET /containers/:id/text
  goto <container> <url> [--tab=<id>]       跳转
  click <container> <ref|sel|text> [--force=...] [--within=...] [--tab=<id>]
  fill <container> <ref|sel|text> <text> [--tab=<id>]
  press <container> <key> [--tab=<id>]
  hover <container> <ref> [--tab=<id>]
  scroll <container> [--to=top|bottom] [--dy=600] [--dx=0] [--ref=@3] [--selector=css] [--tab=<id>]
  select <container> <ref> [--value=v|--label=l] [--tab=<id>]
  upload <container> <ref> <file1> [file2...] [--tab=<id>]
  back | forward | reload <container> [--tab=<id>]
  wait <container> [--text=...|--selector=...|--url=...|--ref=...] [--timeout=20000] [--tab=<id>]
                                            只给位置参数时默认当 text

批量、诊断与截图：
  batch <container> <file.json|-> [--tab=<id>]
                                            读取步骤数组或 { steps, stopOnError, vars }，POST /batch
  eval <container> <js> [--tab=<id>]        在页面执行 JS，POST /debug/eval
  diag <container> [--clear] [--dialog=accept|dismiss] [--tab=<id>]
                                            控制台/网络/弹窗诊断
  shot <container> [out.png] [--full] [--selector=...] [--scale=2] [--tab=<id>]
                                            截图；给 out.png 时写本地文件

示例：
  strata list
  strata snap 客户A --mode=ax --max=200
  strata click 客户A "@12" --tab=t_abc
  strata fill 客户A "input[name=name]" "测试客户"
  strata batch 客户A steps.json --tab=t_abc
  strata diag 客户A --clear --dialog=accept
  strata shot 客户A shot.png --full --scale=2
`

function gatewayInfoPath() {
  const env = process.env.STRATA_GATEWAY_INFO || process.env.FXK_GATEWAY_INFO
  if (env) return env
  return CANDIDATES.find((p) => {
    try { return fs.existsSync(p) } catch { return false }
  }) || CANDIDATES[0]
}

function readGatewayInfo() {
  const file = gatewayInfoPath()
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    throw new Error(`找不到网关信息（${file}）。Strata 未启动或尚未生成 gateway.json，请先打开 Strata.app。`)
  }
  let info
  try {
    info = JSON.parse(raw)
  } catch {
    throw new Error(`网关信息格式错误：${file}`)
  }
  if (!info || !info.port || !info.token) {
    throw new Error(`网关信息缺少 port/token：${file}`)
  }
  return info
}

async function call(method, endpoint, body) {
  const { port, token } = readGatewayInfo()
  const headers = {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
    'x-fxk-agent': process.env.STRATA_AGENT || 'strata-cli',
  }
  let res
  try {
    res = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new Error(`连不上 Strata 网关（127.0.0.1:${port}）。Strata 未启动或本地网关不可达，请先打开 Strata.app。`)
  }

  const ct = res.headers.get('content-type') || ''
  if (ct.startsWith('image/')) {
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return Buffer.from(await res.arrayBuffer())
  }
  if (ct.startsWith('text/')) {
    const text = await res.text()
    if (!res.ok) throw new Error(`HTTP ${res.status}：${text}`)
    return text
  }

  const text = await res.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (!res.ok) {
    const detail = data && typeof data === 'object' && data.error ? data.error : (typeof data === 'string' ? data : JSON.stringify(data))
    throw new Error(`HTTP ${res.status}：${detail || '请求失败'}`)
  }
  return data
}

/** 同时支持 --k=v 与 --k v；布尔参数按命令声明，避免吞掉后面的位置参数。 */
function parseArgs(argv, booleans = []) {
  const opts = {}
  const positional = []
  const bool = new Set(booleans)
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') { positional.push(...argv.slice(i + 1)); break }
    if (a === '-h') { opts.help = true; continue }
    if (!a.startsWith('--')) { positional.push(a); continue }
    const eq = a.indexOf('=')
    if (eq > 0) {
      opts[a.slice(2, eq)] = a.slice(eq + 1)
      continue
    }
    const key = a.slice(2)
    if (bool.has(key)) { opts[key] = true; continue }
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) { opts[key] = next; i++ }
    else opts[key] = true
  }
  return { opts, positional }
}

function emit(data, opts, text) {
  if (opts.json) {
    console.log(JSON.stringify(data, null, 2))
    return
  }
  if (text !== undefined) console.log(text)
  else console.log(JSON.stringify(data, null, 2))
}

function enc(v) {
  return encodeURIComponent(String(v))
}

function num(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

function tabQuery(opts, extra = {}) {
  const q = new URLSearchParams()
  if (opts.tab) q.set('tab', opts.tab)
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v))
  }
  const s = q.toString()
  return s ? `?${s}` : ''
}

function printContainers(data) {
  const list = Array.isArray(data?.containers) ? data.containers : []
  if (!list.length) { console.log('（没有容器）'); return }
  for (const c of list) {
    const badges = [
      `region=${c.region || 'default'}`,
      c.ephemeral ? 'ephemeral/临时' : '',
      c.state || '',
    ].filter(Boolean)
    console.log(`${c.name}  [${c.id}]  ${badges.join('  ')}`)
    for (const t of c.tabs || []) {
      console.log(`   ${t.id === c.activeTabId ? '▸' : ' '} ${t.id}  ${t.title || '(无标题)'}  ${t.url}`)
    }
  }
}

function printTabs(data) {
  const tabs = Array.isArray(data?.tabs) ? data.tabs : []
  if (!tabs.length) { console.log('（没有页签）'); return }
  for (const t of tabs) {
    console.log(`${t.id === data.activeTabId ? '▸' : ' '} ${t.id}  ${t.title || '(无标题)'}  ${t.url}`)
  }
}

async function main() {
  const argv = process.argv.slice(2)
  const cmd = argv[0]
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    console.log(HELP)
    return
  }

  switch (cmd) {
    case 'health': {
      const { opts } = parseArgs(argv.slice(1), ['json'])
      emit(await call('GET', '/health'), opts)
      return
    }

    case 'containers':
    case 'list': {
      const { opts } = parseArgs(argv.slice(1), ['json'])
      const data = await call('GET', '/containers')
      if (opts.json) emit(data, opts)
      else printContainers(data)
      return
    }

    case 'new': {
      const { opts, positional } = parseArgs(argv.slice(1), ['ephemeral', 'foreground', 'json'])
      const name = positional[0]
      if (!name) throw new Error('用法：strata new <name> [url] [--region=<id>] [--ephemeral] [--proxy=<url>] [--foreground]')
      const body = { name, url: positional[1] }
      if (opts.region) body.region = opts.region
      if (opts.ephemeral) body.ephemeral = true
      if (opts.proxy) body.proxy = opts.proxy
      if (opts.foreground) body.foreground = true
      const data = await call('POST', '/containers', body)
      emit(data, opts, opts.json ? undefined : JSON.stringify(data.container || data, null, 2))
      return
    }

    case 'rm': {
      const { opts, positional } = parseArgs(argv.slice(1), ['force', 'json'])
      const container = positional[0]
      if (!container) throw new Error('用法：strata rm <container> [--force]')
      const data = await call('DELETE', `/containers/${enc(container)}${opts.force ? '?force=1' : ''}`)
      emit(data, opts, `removed ${container}`)
      return
    }

    case 'region': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const [container, regionId] = positional
      if (!container || !regionId) throw new Error('用法：strata region <container> <regionId|default>')
      const data = await call('POST', `/containers/${enc(container)}/region`, {
        region: regionId === 'default' ? '' : regionId,
      })
      emit(data, opts, `region ${container} = ${data?.region || 'default'}`)
      return
    }

    case 'tabs': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const container = positional[0]
      if (!container) throw new Error('用法：strata tabs <container>')
      const data = await call('GET', `/containers/${enc(container)}/tabs${tabQuery(opts)}`)
      if (opts.json) emit(data, opts)
      else printTabs(data)
      return
    }

    case 'tab': {
      const { opts, positional } = parseArgs(argv.slice(1), ['nogroup', 'foreground', 'json'])
      const [container, url] = positional
      if (!container || !url) throw new Error('用法：strata tab <container> <url> [--group=<name>|--nogroup] [--foreground]')
      const body = {
        url,
        group: opts.nogroup ? '' : (opts.group || 'Agent Auto'),
        foreground: !!opts.foreground,
      }
      if (opts.tab) body.tab = opts.tab
      const data = await call('POST', `/containers/${enc(container)}/tabs`, body)
      emit(data, opts, `tab ${data?.tab?.id || ''}  ${data?.group ? '组=' + data.group.name + '(' + data.group.id + ')' : '未分组'}`)
      return
    }

    case 'close-group': {
      const { opts, positional } = parseArgs(argv.slice(1), ['keep', 'json'])
      const container = positional[0]
      const group = positional[1] || 'Agent Auto'
      if (!container) throw new Error('用法：strata close-group <container> [group] [--keep]')
      const data = await call('DELETE', `/containers/${enc(container)}/groups/${enc(group)}?closeTabs=${opts.keep ? '0' : '1'}`)
      emit(data, opts, `已${opts.keep ? '解散' : '关闭'}分组「${data?.name || group}」`)
      return
    }

    case 'snap': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const container = positional[0]
      if (!container) throw new Error('用法：strata snap <container> [--mode=ax|text|dom] [--max=250] [--tab=<id>]')
      const extra = {
        mode: opts.mode || 'ax',
        max: opts.max || 250,
        format: opts.json ? undefined : 'text',
      }
      const data = await call('GET', `/containers/${enc(container)}/snapshot${tabQuery(opts, extra)}`)
      if (opts.json) emit(data, opts)
      else console.log(typeof data === 'string' ? data : JSON.stringify(data, null, 2))
      return
    }

    case 'text': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const container = positional[0]
      if (!container) throw new Error('用法：strata text <container> [--max=12000] [--tab=<id>]')
      const data = await call('GET', `/containers/${enc(container)}/text${tabQuery(opts, { max: opts.max || 12000 })}`)
      if (opts.json) emit(data, opts)
      else console.log(String(data?.text ?? ''))
      return
    }

    case 'goto': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const [container, url] = positional
      if (!container || !url) throw new Error('用法：strata goto <container> <url> [--tab=<id>]')
      emit(await call('POST', `/containers/${enc(container)}/goto`, { url, tab: opts.tab }), opts)
      return
    }

    case 'click': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const [container, ...rest] = positional
      if (!container || !rest.length) throw new Error('用法：strata click <container> <ref|sel|text> [--force=...] [--within=...] [--tab=<id>]')
      const body = { action: 'click', ref: rest.join(' '), tab: opts.tab }
      if (opts.force !== undefined) body.force = opts.force === true ? 'auto' : opts.force
      if (opts.within !== undefined) body.within = opts.within
      const data = await call('POST', `/containers/${enc(container)}/act`, body)
      emit(data, opts, JSON.stringify(data?.result ?? data))
      return
    }

    case 'fill': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const [container, ref, ...rest] = positional
      if (!container || !ref) throw new Error('用法：strata fill <container> <ref|sel|text> <text> [--tab=<id>]')
      const data = await call('POST', `/containers/${enc(container)}/act`, {
        action: 'fill', ref, text: rest.join(' '), tab: opts.tab,
      })
      emit(data, opts, JSON.stringify(data?.result ?? data))
      return
    }

    case 'press': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const [container, ...rest] = positional
      if (!container || !rest.length) throw new Error('用法：strata press <container> <key> [--tab=<id>]')
      const data = await call('POST', `/containers/${enc(container)}/act`, {
        action: 'press', key: rest.join(' '), tab: opts.tab,
      })
      emit(data, opts, JSON.stringify(data?.result ?? data))
      return
    }

    case 'hover': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const [container, ...rest] = positional
      if (!container || !rest.length) throw new Error('用法：strata hover <container> <ref> [--tab=<id>]')
      const data = await call('POST', `/containers/${enc(container)}/act`, {
        action: 'hover', ref: rest.join(' '), tab: opts.tab,
      })
      emit(data, opts, JSON.stringify(data?.result ?? data))
      return
    }

    case 'scroll': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const container = positional[0]
      if (!container) throw new Error('用法：strata scroll <container> [--to=top|bottom] [--dy=600] [--dx=0] [--ref=@3] [--selector=css] [--tab=<id>]')
      const body = { action: 'scroll', tab: opts.tab }
      if (opts.to !== undefined) body.to = opts.to
      if (opts.dy !== undefined) body.dy = num(opts.dy)
      if (opts.dx !== undefined) body.dx = num(opts.dx)
      if (opts.ref !== undefined) body.ref = opts.ref
      if (opts.selector !== undefined) body.selector = opts.selector
      if (body.to === undefined && body.dy === undefined && body.dx === undefined && body.ref === undefined && body.selector === undefined) {
        body.dy = 600
      }
      const data = await call('POST', `/containers/${enc(container)}/act`, body)
      emit(data, opts, JSON.stringify(data?.result ?? data))
      return
    }

    case 'select': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const [container, ref] = positional
      if (!container || !ref) throw new Error('用法：strata select <container> <ref> [--value=v|--label=l] [--tab=<id>]')
      const body = { action: 'select', ref, tab: opts.tab }
      if (opts.value !== undefined) body.value = opts.value
      if (opts.label !== undefined) body.label = opts.label
      const data = await call('POST', `/containers/${enc(container)}/act`, body)
      emit(data, opts, JSON.stringify(data?.result ?? data))
      return
    }

    case 'upload': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const [container, ref, ...files] = positional
      if (!container || !ref || !files.length) throw new Error('用法：strata upload <container> <ref> <file1> [file2...] [--tab=<id>]')
      const data = await call('POST', `/containers/${enc(container)}/act`, {
        action: 'upload', ref, files, tab: opts.tab,
      })
      emit(data, opts, JSON.stringify(data?.result ?? data))
      return
    }

    case 'back':
    case 'forward':
    case 'reload': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const container = positional[0]
      if (!container) throw new Error(`用法：strata ${cmd} <container> [--tab=<id>]`)
      const data = await call('POST', `/containers/${enc(container)}/act`, { action: cmd, tab: opts.tab })
      emit(data, opts, JSON.stringify(data?.result ?? data))
      return
    }

    case 'wait': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const container = positional[0]
      if (!container) throw new Error('用法：strata wait <container> [--text=...|--selector=...|--url=...|--ref=...] [--timeout=20000] [--tab=<id>]')
      const body = { action: 'wait', tab: opts.tab, timeoutMs: num(opts.timeout) || 20000 }
      for (const k of ['text', 'selector', 'url', 'ref']) {
        if (opts[k] !== undefined) body[k] = opts[k]
      }
      if (body.text === undefined && body.selector === undefined && body.url === undefined && body.ref === undefined) {
        if (positional.length > 1) body.text = positional.slice(1).join(' ')
        else throw new Error('wait 需要 --text/--selector/--url/--ref 之一，或直接给位置参数作为文字')
      }
      const data = await call('POST', `/containers/${enc(container)}/act`, body)
      emit(data, opts, JSON.stringify(data?.result ?? data))
      return
    }

    case 'batch': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const [container, file] = positional
      if (!container || !file) throw new Error('用法：strata batch <container> <file.json|-> [--tab=<id>]')
      const raw = file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8')
      let parsed
      try { parsed = JSON.parse(raw) } catch (e) { throw new Error(`批处理 JSON 解析失败：${e.message}`) }
      let spec
      if (Array.isArray(parsed)) spec = { steps: parsed }
      else if (parsed && typeof parsed === 'object') spec = { ...parsed }
      else throw new Error('批处理 JSON 必须是步骤数组或 { steps, stopOnError, vars } 对象')
      if (opts.tab) spec.tab = opts.tab
      const data = await call('POST', `/containers/${enc(container)}/batch`, spec)
      emit(data, opts)
      return
    }

    case 'eval': {
      const { opts, positional } = parseArgs(argv.slice(1), ['json'])
      const [container, ...rest] = positional
      if (!container || !rest.length) throw new Error('用法：strata eval <container> <js> [--tab=<id>]')
      const data = await call('POST', '/debug/eval', {
        container, code: rest.join(' '), tab: opts.tab,
      })
      emit(data, opts)
      return
    }

    case 'diag': {
      const { opts, positional } = parseArgs(argv.slice(1), ['clear', 'json'])
      const container = positional[0]
      if (!container) throw new Error('用法：strata diag <container> [--clear] [--dialog=accept|dismiss] [--tab=<id>]')
      const usePost = opts.clear || opts.dialog !== undefined
      let data
      if (usePost) {
        const body = { tab: opts.tab, clear: !!opts.clear }
        if (opts.dialog !== undefined) body.dialogPolicy = opts.dialog
        data = await call('POST', `/containers/${enc(container)}/diagnostics`, body)
      } else {
        data = await call('GET', `/containers/${enc(container)}/diagnostics${tabQuery(opts, { clear: undefined })}`)
      }
      emit(data, opts)
      return
    }

    case 'shot': {
      const { opts, positional } = parseArgs(argv.slice(1), ['full', 'json'])
      const [container, out] = positional
      if (!container) throw new Error('用法：strata shot <container> [out.png] [--full] [--selector=...] [--scale=2] [--tab=<id>]')
      const body = {
        tab: opts.tab,
        full: !!opts.full,
        scale: num(opts.scale) || 1,
        base64: !!out,
      }
      if (opts.selector !== undefined) body.selector = opts.selector
      const data = await call('POST', `/containers/${enc(container)}/screenshot`, body)
      if (out && data?.base64) {
        fs.writeFileSync(out, Buffer.from(data.base64, 'base64'))
        if (opts.json) emit(data, opts)
        else console.log(`saved ${out}  ${data.width}x${data.height}  ${((data.bytes || 0) / 1024).toFixed(1)}KB`)
      } else if (opts.json) {
        emit(data, opts)
      } else {
        console.log(`saved ${data?.path || '(未存盘)'}  ${data?.width}x${data?.height}  ${((data?.bytes || 0) / 1024).toFixed(1)}KB`)
      }
      return
    }

    default:
      throw new Error(`未知命令：${cmd}\n\n${HELP}`)
  }
}

main().catch((e) => {
  console.error(e?.message || String(e))
  process.exit(1)
})
