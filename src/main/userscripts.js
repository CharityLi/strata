// 内置用户脚本宿主（油猴运行时）· 主进程侧
// 职责：脚本存储与元数据解析、@match 匹配、@require/@resource 依赖缓存、
//       GM_* API 的主进程后端（本地存储 / 跨域请求 / 剪贴板 / 菜单命令）。
// 页面侧执行器见 src/preload/userscript-host.cjs。
//
// 设计取舍：
// ① 不把第三方脚本打进安装包（LinkSwift 是 AGPL-3.0，随包分发会传染本项目授权），
//    脚本一律运行时从官方源装进 userData/userscripts/，由用户自己点安装。
// ② 依赖（@require / @resource）安装时缓存到本地，页面加载不再联网，断网可用也不慢。
// ③ bootstrap 走 sendSync：页面 document-start 就必须拿到脚本，异步来不及。
//    只有命中的脚本才读源码，未命中页面零开销。
// ④ 菜单项的身份是脚本自己声明的 menuId，不是显示文案。
//    内置脚本会把「（当前开/关）」拼进文案里，同一个菜单项每切一次状态就换一个名字，
//    若拿 name 当键就会被当成新菜单不断累加（设置页越开越多条）。

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { app, net } from 'electron'
// UA 只从 container/ua.js 取（t44 收口：UA 必须由内核版本拼出来，保证 JS 层与 HTTP 层自洽）。
import { CHROME_UA } from './container/ua.js'

const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex')
const ESC_RE = /[.+^$(){}|[\]\\]/g

function dirs() {
  const base = path.join(app.getPath('userData'), 'userscripts')
  return {
    base,
    index: path.join(base, 'index.json'),
    deps: path.join(base, '_deps'),
    gm: path.join(base, 'gm.json'),
  }
}

let scripts = []
let gmStore = {}
const codeCache = new Map()
const depCache = new Map()
// scriptId -> [{ id, menuId, name, wcId, seq }]
// 一个菜单项在每个页面各注册一份（页面主世界里的闭包只能在自己的页面执行），
// 所以这里记的是「注册记录」，显示给用户看的那一份由 latestMenus() 聚合。
let menuCommands = {}
// 单调递增序号：菜单 id 原来用 list.length 拼，清理/删除之后长度回退会复用 id，
// id 会被渲染层拿去回传点击，复用等于把点击打到另一条菜单上。
let menuSeq = 0
// 本页 bootstrap 命中的脚本（wcId -> Set<scriptId>）。
// 为什么需要这一层：menu 的 scriptId 是页面主世界传上来的参数，页面可以随手填别人的 id，
// 于是「给别的脚本挂菜单项」会被原样登记进 menuCommands，壳侧菜单里就出现归属错误的条目
// —— 用户以为点的是官方脚本的菜单，实际来源是另一个页面（用户可见的伪造面，t135 A1）。
// 校验必须钉在「这个页面到底注入了哪些脚本」这个事实上，而那个事实就是 bootstrap 算出来的
// 命中清单。也不采用「启动期算一次」的缓存：脚本启用/禁用会改变命中集合，页面重载时
// bootstrap 会重算并覆盖这里，判据因此实时跟随，不需要额外的失效钩子。
const pageHits = new Map()
let started = false

function ensureDirs() {
  const d = dirs()
  fs.mkdirSync(d.deps, { recursive: true })
  return d
}

/* ---------------- 内置脚本（随安装包分发，不进 userData） ----------------
 * 文件放 src/main/inject/builtin/*.user.js，打包时随 src 一起进包。
 * 每次启动按包内文件重新解析元数据（版本 / 匹配规则以文件为准，升级自然带走新版），
 * 只保留用户自己的启用/停用状态。内置脚本不允许删除，只能停用。
 * 代码始终从包内读取，不复制进 userData —— 用户清缓存也不会失效。 */
const builtinIds = new Set()
const builtinCode = new Map()

function builtinDir() {
  return path.join(app.getAppPath(), 'src/main/inject/builtin')
}

export function ensureBuiltin() {
  let dir = ''
  try { dir = builtinDir() } catch (e) { return scripts }
  let files = []
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.user.js')).sort()
  } catch (e) { return scripts }
  let changed = false
  for (const f of files) {
    let text = ''
    try { text = fs.readFileSync(path.join(dir, f), 'utf8') } catch (e) { continue }
    let meta = null
    try { meta = parseMeta(text) } catch (e) { continue }
    if (!meta || !meta.name) continue
    const id = 'builtin-' + sha1(f).slice(0, 8)
    builtinIds.add(id)
    builtinCode.set(id, text)
    const prev = scripts.find((s) => s.id === id)
    const rec = {
      id,
      name: meta.name,
      namespace: meta.namespace || '',
      version: meta.version || '',
      description: meta.description || '',
      icon: meta.icon || '',
      matches: meta.matches || [],
      includes: meta.includes || [],
      excludes: meta.excludes || [],
      runAt: meta.runAt || 'document-end',
      grants: meta.grants || [],
      // @connect 是 t127 特权收口的授权声明，必须跟着记录走（否则 privilegeOf 读不到）
      connect: meta.connect || [],
      requires: meta.requires || [],
      resources: meta.resources || {},
      sourceUrl: 'builtin:' + f,
      channel: 'builtin',
      enabled: prev ? prev.enabled !== false : true,
      installedAt: prev ? prev.installedAt : Date.now(),
      size: Buffer.byteLength(text),
      depState: 'ok',
      builtin: true,
    }
    if (prev) {
      if (JSON.stringify(prev) !== JSON.stringify(rec)) { Object.assign(prev, rec); changed = true }
    } else { scripts.push(rec); changed = true }
  }
  if (changed) saveIndex()
  return scripts
}

export function loadIndex() {
  const d = ensureDirs()
  try {
    const raw = JSON.parse(fs.readFileSync(d.index, 'utf8'))
    scripts = Array.isArray(raw && raw.scripts) ? raw.scripts : []
  } catch { scripts = [] }
  try { gmStore = JSON.parse(fs.readFileSync(d.gm, 'utf8')) || {} } catch { gmStore = {} }
  started = true
  ensureBuiltin()
  migrateConnect()
  return scripts
}

/**
 * 老索引（t127 之前装的脚本）没有 connect 字段。不迁移的后果：用户升级后，
 * 所有「窄匹配 + @connect」脚本会突然全部被拒 —— 看起来像我们把功能改坏了。
 * 这里读回脚本文本重新解析 @connect 并写回索引（一次性，装过多少脚本就解析多少次）。
 */
/** 两个 @connect 列表是否等价（逐项、保序；迁移的写盘判据）。 */
function connectEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (String(a[i]) !== String(b[i])) return false
  return true
}

/** 这条安装记录是否需要从脚本头补 @connect（t131 A2；判据见 migrateConnect 的注释）。 */
export function needsConnectMigration(rec) {
  const c = rec && rec.connect
  return !Array.isArray(c) || c.length === 0
}

function migrateConnect() {
  let changed = false
  for (const s of scripts) {
    if (builtinIds.has(s.id)) continue
    // t131 A2：旧判据是「Array.isArray(s.connect) 就跳过」，把 connect: [] 也当成已迁移。
    // t130 在隔离实例 7503 复现过：记录被写成空数组之后永不自愈 —— 脚本头部明明还有 @connect，
    // 迁移却再也不会跑（用户看到的是「升级了还是不工作」）。判「是否真声明过」要看长度：
    //   · 非空数组 ⇒ 已有结论，跳过（幂等，不重写）
    //   · 缺字段 / 空数组 ⇒ 重读脚本头再解析
    // 代价是「确实没写 @connect」的脚本每次启动多读一次自己的源码（几 KB），换来索引被写坏也能自愈。
    if (!needsConnectMigration(s)) continue
    try {
      const text = fs.readFileSync(path.join(dirs().base, s.id + '.js'), 'utf8')
      const next = parseMeta(text).connect || []
      // 只在结果真的不同时写盘：源里确实没有 @connect 的脚本，每次启动都会重解析一遍
      // （这是「索引被写坏也能自愈」的代价），但不必每次都把 index.json 重写一次。
      if (!connectEqual(s.connect, next)) { s.connect = next; changed = true }
    } catch (e) {
      // 脚本文件丢了（用户手动删过）：当成「没有声明任何域」，不阻断启动。
      // 只有「缺字段」或「原来非空」才需要写回——空数组再写一次没有意义。
      if (!Array.isArray(s.connect) || s.connect.length) { s.connect = []; changed = true }
    }
  }
  if (changed) saveIndex()
}

function saveIndex() {
  const d = ensureDirs()
  fs.writeFileSync(d.index, JSON.stringify({ version: 1, scripts }, null, 2))
}

function saveGm() {
  fs.writeFileSync(dirs().gm, JSON.stringify(gmStore))
}

/* ---------------- 元数据解析 ---------------- */

export function parseMeta(text) {
  const m = /\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/.exec(text)
  const meta = { name: '', namespace: '', version: '', description: '', matches: [], includes: [], excludes: [], runAt: 'document-end', requires: [], resources: {}, grants: [], connect: [], icon: '' }
  if (!m) return meta
  for (const line of m[1].split('\n')) {
    const mm = /^\s*\/\/\s*@([\w:-]+)\s+(.*?)\s*$/.exec(line)
    if (!mm) continue
    const key = mm[1]
    const val = mm[2]
    if (key === 'name') meta.name = val
    else if (key === 'namespace') meta.namespace = val
    else if (key === 'version') meta.version = val
    else if (key === 'description') meta.description = val
    else if (key === 'icon') meta.icon = val
    else if (key === 'run-at') meta.runAt = val
    else if (key === 'match') meta.matches.push(val)
    else if (key === 'include') meta.includes.push(val)
    else if (key === 'exclude') meta.excludes.push(val)
    else if (key === 'require') meta.requires.push(val)
    else if (key === 'grant') meta.grants.push(val)
    else if (key === 'connect') meta.connect.push(val)
    else if (key === 'resource') {
      const parts = val.split(/\s+/)
      const name = parts.shift()
      if (name && parts.length) meta.resources[name] = parts.join(' ')
    }
  }
  if (meta.grants.includes('*')) meta.grants = ['*']
  return meta
}

/**
 * 把 pattern / @connect 里的 host 段拆成「主机名 + 端口」。
 *
 * 为什么必须拆（F-T124-03，t127）：旧实现拿 host 段整串去和 u.hostname 比，
 * *://127.0.0.1:7952/* 里的 :7952 被当成主机名的一部分，永远比不中 —— 脚本静默
 * matched=0，用户以为脚本没生效。而特权收口要求用户能精确写 @connect host:port，
 * 匹配层若认不得端口，这份精确授权就是假的（授权面只能退化成裸 host，过宽）。
 */
function splitHostPort(host) {
  const s = String(host || '')
  // IPv6 字面量：[::1] 或 [::1]:8080
  // 方括号必须保留：WHATWG URL 的 hostname 对 IPv6 返回的是带方括号的 "[::1]"，
  // 剥掉之后 '::1' 永远比不中（F-T128-03：IPv6 永远无法授权，而且拒绝文案会把
  // 主机 + 端口拼成非法的 "::1:9001"）。
  if (s.startsWith('[')) {
    const close = s.indexOf(']')
    if (close < 0) return { name: s, port: '' }
    const rest = s.slice(close + 1)
    return { name: s.slice(0, close + 1), port: rest.startsWith(':') ? rest.slice(1) : '' }
  }
  const i = s.lastIndexOf(':')
  // 只在「冒号后面全是数字」时才当端口，避免把裸 IPv6（::1）切坏
  if (i > 0 && /^[0-9]+$/.test(s.slice(i + 1))) return { name: s.slice(0, i), port: s.slice(i + 1) }
  return { name: s, port: '' }
}

/** 浏览器会把默认端口吃掉（http://a:80/ 的 u.port 是空串），比较前先补回来。 */
function effectivePort(u) {
  if (!u) return ''
  if (u.port) return u.port
  if (u.protocol === 'http:') return '80'
  if (u.protocol === 'https:') return '443'
  return ''
}

export function matchPattern(pattern, href) {
  if (!pattern) return false
  if (pattern === '<all_urls>') return /^https?:/i.test(href)
  const m = /^([a-z*]+):\/\/([^/]*)(\/.*)?$/i.exec(pattern)
  if (!m) {
    try {
      if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) {
        return new RegExp(pattern.slice(1, -1), 'i').test(href)
      }
      return href.includes(pattern)
    } catch (e) { return false }
  }
  let u
  try { u = new URL(href) } catch (e) { return false }
  const scheme = m[1]
  const hostSpec = splitHostPort(m[2])
  const rawPath = m[3]
  if (scheme !== '*' && scheme.toLowerCase() !== u.protocol.replace(':', '').toLowerCase()) return false
  const name = hostSpec.name.toLowerCase()
  const hostname = u.hostname.toLowerCase()
  const hostOk = name === '*'
    ? true
    : name.startsWith('*.')
      ? (hostname === name.slice(2) || hostname.endsWith('.' + name.slice(2)))
      : name === hostname
  if (!hostOk) return false
  // 端口只在 pattern 明写时才约束：不写端口 = 该主机的所有端口（与油猴 / 浏览器扩展的
  // 既有语义一致，写四条 @match 域名的老脚本行为完全不变）。
  if (hostSpec.port && hostSpec.port !== effectivePort(u)) return false
  const p = rawPath || '/*'
  const re = new RegExp('^' + p.replace(ESC_RE, '\\$&').replace(/\*/g, '.*') + '$')
  return re.test(u.pathname + u.search)
}

function scriptMatches(s, href) {
  const hit = (s.matches || []).some((p) => matchPattern(p, href)) || (s.includes || []).some((p) => matchPattern(p, href))
  if (!hit) return false
  if ((s.excludes || []).some((p) => matchPattern(p, href))) return false
  return true
}

/* ---------------- 授权域（页面级 → 授权域级，t127） ---------------- */

/**
 * 一条 @connect / @match 的域写法归一成 { host, port, sub, label }。
 *
 * 接受：example.com、*.example.com、example.com:8080、http://example.com:8080/x、[::1]:9001
 * 拒绝（返回 null）：* 与 <all_urls> —— 通配授权一律不接受（t125 §4.4：装一个脚本
 * 不该等于「允许它读遍全网」）。A3 起不再静默丢弃：privilegeOf 会记下来并写进拒绝文案。
 *
 * opts.subByDefault（t129 A1）—— 这是 @connect 与 @match 的语义分界：
 *   · @connect 传 true：按油猴生态惯例，「@connect example.com」的含义是
 *     「example.com 及其子域」。LinkSwift 1.1.4 就靠这个连 api.guangyangpan.com /
 *     api.cloud.189.cn / drive-pc.quark.cn / xluser-ssl.xunlei.com / vip.yun.139.com
 *     —— 按精确匹配处理会让这些真实脚本大面积失效。
 *   · @match 传 false（保持精确）：@match 是注入范围，放宽等于让脚本注入到自己
 *     没声明的站点上，是完全不同的一件事，不能共用一个默认值。
 */
function domainOf(raw, opts) {
  const o = opts || {}
  let s = String(raw || '').trim()
  if (!s) return null
  if (s === '*' || s === '<all_urls>') return null
  const mm = /^[a-z*]+:\/\/(.*)$/i.exec(s)
  if (mm) s = mm[1]
  s = s.replace(/\/.*$/, '').trim()
  if (!s || s === '*') return null
  let sub = false
  if (s.startsWith('*.')) { sub = true; s = s.slice(2) }
  else if (o.subByDefault === true) sub = true
  const spec = splitHostPort(s)
  const name = spec.name.toLowerCase()
  if (!name || name === '*') return null
  return {
    host: name,
    port: spec.port,
    sub: sub,
    // 文案用「example.com（含子域）」而不是「*.example.com」：用户写的是裸域，
    // 回显成带星号的形式会让人以为自己写错了。
    label: name + (spec.port ? ':' + spec.port : '') + (sub ? '（含子域）' : ''),
  }
}

/**
 * 一个脚本贡献哪些跨站域，以及它是不是「宽匹配脚本」。
 *
 * 为什么宽匹配脚本整体不贡献授权（t125 §4.1 的设计，t127 契约要求保留）：
 * <all_urls> / host=* 的脚本是「通用工具」（广告净化、通用增强），用户装它时并没有
 * 同意「它可以替任何一个页面去读我的邮箱 / 后台」。而窄匹配脚本的 host 清单是写在
 * 脚本头里、安装时可读的意图声明。所以只有**完全不含宽匹配**的脚本才贡献跨站域；
 * 一旦含宽匹配，它自己也只能在本页 origin 内发请求（@connect 除外）。
 */
function domainsOfScript(s) {
  const out = { wide: false, domains: [] }
  const pats = [].concat(s.matches || [], s.includes || [])
  for (const p of pats) {
    const pat = String(p || '').trim()
    if (!pat) continue
    if (pat === '<all_urls>') { out.wide = true; continue }
    const m = /^([a-z*]+):\/\/([^/]*)(\/.*)?$/i.exec(pat)
    // 正则 / includes 兜底形式认不出边界，一律按宽匹配算（宁可少授权）
    if (!m) { out.wide = true; continue }
    const spec = splitHostPort(m[2])
    const name = spec.name.toLowerCase()
    if (!name || name === '*') { out.wide = true; continue }
    // @match 侧显式传 false：注入范围必须精确（t129 A1 的红线：不要顺手放宽 @match）
    const d = domainOf(spec.port ? name + ':' + spec.port : name, { subByDefault: false })
    if (d) out.domains.push(d)
    else out.wide = true
  }
  return out
}

/**
 * 算「本页可用的特权域」= 本页 origin ∪ 本页命中的窄匹配脚本的 @match / @connect 域。
 * GM_xmlhttpRequest 与 GM_download 都拿这份结果做判据（两个入口，一个函数）。
 */
export function privilegeOf(href) {
  const out = { href: String(href || ''), allowed: [], wideScripts: [], wildcardConnects: [] }
  let u = null
  try { u = new URL(String(href || '')) } catch (e) { u = null }
  if (u && /^https?:$/i.test(u.protocol)) {
    // 同源永远允许：页面自己本来就能读自己的源，桥不需要额外授权。
    out.allowed.push({
      host: u.hostname.toLowerCase(), port: effectivePort(u), sub: false,
      label: u.host, from: '本页 origin',
    })
  }
  if (!started) loadIndex()
  for (const s of scripts) {
    if (!s.enabled) continue
    if (!scriptMatches(s, href)) continue
    const own = domainsOfScript(s)
    if (own.wide) {
      // @match 宽 ⇒ 不贡献 @match 域（t127 的保守设计保留：<all_urls> 脚本不该替任意
      // 页面去读它的 @match 域）。
      out.wideScripts.push(s.name || s.id)
    } else {
      for (const d of own.domains) {
        out.allowed.push({ host: d.host, port: d.port, sub: d.sub, label: d.label, from: s.name || s.id })
      }
    }
    // @connect 与 @match 是两件事（t129 A2）：@match 说「在哪注入」，@connect 说「能连哪」。
    // 作者显式写了 @connect alipan.com 就是只授权这一个域，不能因为他顺手写了 <all_urls>
    // 就把整条 @connect 丢掉 —— 丢掉会让拒绝文案的「加 // @connect」建议自相矛盾：加了也没用
    // （F-T128-04 就是这么来的）。
    for (const raw of s.connect || []) {
      const text = String(raw || '').trim()
      if (text === '*' || text === '<all_urls>') {
        // 通配授权不支持：等于「允许脚本连任意域」，配合 t125 E4 的闭包劫持会把洞重新打开。
        // 但绝不静默丢弃（t129 A3）：记下脚本名，写进拒绝文案，用户才知道该改成具体域名。
        out.wildcardConnects.push(s.name || s.id)
        continue
      }
      const d = domainOf(text, { subByDefault: true })
      if (!d) continue
      out.allowed.push({ host: d.host, port: d.port, sub: d.sub, label: d.label, from: (s.name || s.id) + ' 的 @connect' })
    }
  }
  return out
}

/* ---------------- 拒绝记录（t131 A4） ---------------- */

/**
 * 为什么要在主进程留一份「最近被拒」：授权域收口之后，脚本请求被拒的唯一可见面原本是脚本
 * 自己的 onerror（t128 实测：网页侧完全看不到）。用户看到的现象是「脚本不工作了」，但不知道
 * 是哪个域被拦、为什么、下一步该写什么。设置页要能回答这三个问题，就必须有人记下拒绝现场；
 * 跨站请求发生在主进程/页面进程里，渲染层拿不到，只能主进程记。
 *
 * 只留内存 ring（不落盘）：这是「最近发生了什么」的诊断信息，不是配置；重启清空符合预期。
 */
const DENIAL_KEEP = 20
const denials = []

/** 最近被拒的请求，新的在前（设置页直接按顺序渲染）。 */
export function denialLog() {
  return denials.slice().reverse()
}

export function clearDenialLog() { denials.length = 0 }

function pageHostOf(href) {
  try { return new URL(String(href || '')).host } catch (e) { return '' }
}

// 拒绝可能来自页面里的循环请求（脚本 onerror 里重试），每毫秒一条也会把「列表该刷新了」刷成洪水。
// 1 秒一次足够：设置页打开时会自己拉一次全量，这里只负责「面板开着的时候别让用户盯着旧数据」。
let lastDenialNotifyAt = 0

function recordDenial(entry) {
  denials.push(entry)
  while (denials.length > DENIAL_KEEP) denials.shift()
  // 通知渲染层刷新（设置面板开着时立刻能看到新的一条）；notify 的接线在 main/index.js。
  // 拒绝不是安装状态变化，但走同一条「列表该刷新了」通道最省——渲染层只按 type 决定要不要重拉。
  const now = Date.now()
  if (now - lastDenialNotifyAt >= 1000) {
    lastDenialNotifyAt = now
    notify({ type: 'denied', host: entry.host, kind: entry.kind })
  }
}

/**
 * targetUrl 是否落在本页授权域内。
 * 被拒时的文案必须可操作：给出「加 // @connect <host>」与当前授权域清单。
 * kind（t131 A4）：'xhr' / 'download' / 'connect'（来源未标注），只用于拒绝记录的分类展示。
 */
export function targetAllowed(href, targetUrl, kind) {
  let u
  try { u = new URL(String(targetUrl || '')) } catch (e) {
    return { ok: false, error: '授权域校验：目标 URL 解析失败：' + targetUrl }
  }
  if (!/^https?:$/i.test(u.protocol)) return { ok: false, error: '只允许 http(s) 请求：' + targetUrl }
  const priv = privilegeOf(href)
  const host = u.hostname.toLowerCase()
  const port = effectivePort(u)
  for (const a of priv.allowed) {
    const hostOk = a.sub ? (host === a.host || host.endsWith('.' + a.host)) : host === a.host
    if (!hostOk) continue
    // 写了端口就必须一致（这就是「精确授权」的意义）；没写端口沿用油猴生态惯例，
    // 允许该主机的任意端口 —— 这条取舍与加固建议写在 t127 报告里。
    if (a.port && a.port !== port) continue
    return { ok: true, host: u.host, via: a.from }
  }
  const labels = []
  for (const a of priv.allowed) if (a.label && !labels.includes(a.label)) labels.push(a.label)
  const shown = labels.slice(0, 8).join('、') || '（空）'
  const more = labels.length > 8 ? ' 等共 ' + labels.length + ' 个' : ''
  const extra = priv.wideScripts.length
    ? '（本页还有宽匹配脚本：' + priv.wideScripts.slice(0, 3).join('、')
      + '，它的 @match 域不贡献跨站授权；它声明的 @connect 照常生效）'
    : ''
  // 通配授权被忽略时必须说出来（t129 A3）：只写 console 等于用户永远不知道。
  const wildNames = Array.from(new Set(priv.wildcardConnects)).slice(0, 3).join('、')
  const wild = wildNames
    ? '注意：本页脚本 ' + wildNames + ' 声明了 // @connect *（通配授权），已按安全策略忽略 —— '
      + '若功能异常，请把它改成具体域名（通配授权等于允许脚本连任意域）。'
    : ''
  const error = '目标 ' + u.host + ' 不在已启用脚本的授权域内。当前授权域：' + shown + more + extra + '。'
    + wild
    + '解决：在脚本头部加一行  // @connect ' + u.host + ' （裸域即覆盖其子域，写端口可收窄范围）；'
    + '窄匹配脚本的 @match 域也会贡献授权，宽匹配 <all_urls> / host=* 不会。'
  // 记账（内容与返回给脚本的文案逐字一致）：设置页拿到的「为什么」就是脚本 onerror 看到的那段，
  // 不让两处各写一份解释 —— 两份文案迟早会漂。
  recordDenial({ at: Date.now(), host: u.host, page: pageHostOf(href), kind: kind || 'connect', message: error })
  return { ok: false, host: u.host, error: error }
}

/** 同上，但直接抛可读错误：GM_xmlhttpRequest 的错误会原样回到脚本 onerror。 */
export function assertTargetAllowed(href, targetUrl, kind) {
  // kind 必须透传下去：拒绝记录靠它区分「跨站请求」与「下载」（t131 A4）。
  const r = targetAllowed(href, targetUrl, kind)
  if (r.ok) return r
  const e = new Error(r.error)
  e.fxkKind = kind || 'xhr'
  throw e
}

/* ---------------- 网络 ---------------- */

// UA 必须与内核自洽：这里曾经写死一个固定主版本号，而容器真实内核是
// process.versions.chrome（t44 已把 UA 收口到 container/ua.js）。脚本请求带着过期的
// 主版本号，等于主动给指纹系统送一条矛盾项（t125 §7 顺带发现，t127 收口）。
const UA = CHROME_UA

async function fetchText(url, tries = 3) {
  const candidates = [url]
  if (/unpkg\.com/.test(url)) {
    candidates.push(url.replace('unpkg.com', 'cdn.jsdelivr.net/npm'))
    candidates.push(url.replace('unpkg.com', 'registry.npmmirror.com'))
  } else if (/cdn\.jsdelivr\.net/.test(url)) {
    candidates.push(url.replace('cdn.jsdelivr.net/npm', 'unpkg.com'))
  }
  let lastErr = null
  for (const u of candidates) {
    for (let i = 0; i < tries; i++) {
      try {
        const res = await net.fetch(u, { headers: { 'user-agent': UA }, redirect: 'follow' })
        if (!res.ok) throw new Error('HTTP ' + res.status)
        const text = await res.text()
        if (!text) throw new Error('响应是空的')
        return { text, url: u }
      } catch (e) {
        lastErr = e
        if (i < tries - 1) await new Promise((r) => setTimeout(r, 300 * (i + 1)))
      }
    }
  }
  throw new Error('下载失败：' + (lastErr && lastErr.message ? lastErr.message : '未知错误'))
}

async function ensureDeps(meta) {
  const d = ensureDirs()
  const requires = []
  for (const url of meta.requires) {
    const key = sha1(url)
    const file = path.join(d.deps, key + '.js')
    let text = depCache.get(key)
    if (text == null) { try { text = fs.readFileSync(file, 'utf8') } catch (e) { text = null } }
    if (text == null) {
      const r = await fetchText(url)
      fs.writeFileSync(file, r.text)
      text = r.text
    }
    depCache.set(key, text)
    requires.push(url)
  }
  for (const name of Object.keys(meta.resources || {})) {
    const url = meta.resources[name]
    const key = 'res-' + sha1(url)
    const file = path.join(d.deps, key + '.txt')
    let text = depCache.get(key)
    if (text == null) { try { text = fs.readFileSync(file, 'utf8') } catch (e) { text = null } }
    if (text == null) {
      const r = await fetchText(url)
      fs.writeFileSync(file, r.text)
      text = r.text
    }
    depCache.set(key, text)
  }
  return requires
}

/* ---------------- 安装 / 管理 ---------------- */

export async function installFromUrl(url, opts) {
  const o = opts || {}
  const clean = String(url || '').trim()
  if (!/^https?:\/\//i.test(clean)) throw new Error('请填完整的 http(s) 地址')
  const r = await fetchText(clean)
  return installFromSource(r.text, { sourceUrl: clean, channel: o.channel || '', enabled: o.enabled !== false })
}

export async function installFromSource(text, opts) {
  const o = opts || {}
  const meta = parseMeta(text)
  if (!meta.name) throw new Error('这个文件不是用户脚本（没有 ==UserScript== 头）')
  if (!meta.matches.length && !meta.includes.length) throw new Error('脚本没有声明 @match，装了也不会生效')
  const id = meta.namespace
    ? sha1(meta.namespace + '|' + meta.name).slice(0, 12)
    : sha1(meta.name + '|' + meta.version).slice(0, 12)
  const d = ensureDirs()
  fs.writeFileSync(path.join(d.base, id + '.js'), text)
  const rec = {
    id,
    name: meta.name,
    namespace: meta.namespace,
    version: meta.version,
    description: meta.description,
    icon: meta.icon,
    matches: meta.matches,
    includes: meta.includes,
    excludes: meta.excludes,
    runAt: meta.runAt,
    grants: meta.grants,
    connect: meta.connect,
    requires: meta.requires,
    resources: meta.resources,
    sourceUrl: o.sourceUrl || '',
    channel: o.channel || '',
    enabled: o.enabled !== false,
    installedAt: Date.now(),
    size: Buffer.byteLength(text),
    depState: 'pending',
  }
  const i = scripts.findIndex((s) => s.id === id)
  if (i >= 0) { rec.installedAt = scripts[i].installedAt; scripts[i] = rec } else scripts.push(rec)
  saveIndex()
  codeCache.set(id, text)
  ensureDeps(meta).then(function () {
    rec.depState = 'ok'
    saveIndex()
    notify({ type: 'deps', id: id, depState: 'ok' })
  }).catch(function (e) {
    rec.depState = 'fail: ' + e.message
    saveIndex()
    notify({ type: 'deps', id: id, depState: rec.depState })
  })
  return rec
}

export function removeScript(id) {
  if (builtinCode.has(id)) return false   // 内置脚本随包分发，只能停用不能删除
  const i = scripts.findIndex((s) => s.id === id)
  if (i < 0) return false
  scripts.splice(i, 1)
  saveIndex()
  codeCache.delete(id)
  try { fs.unlinkSync(path.join(dirs().base, id + '.js')) } catch (e) { /* 文件可能已被手动删掉 */ }
  for (const k of Object.keys(gmStore)) if (k.indexOf(id + '\n') === 0) delete gmStore[k]
  saveGm()
  delete menuCommands[id]
  return true
}

// 依赖是后台抓的：抓完要主动通知渲染层刷新状态，否则列表一直停在「依赖下载中…」
let notifier = null
function notify(payload) {
  try { if (notifier) notifier(payload) } catch (e) { /* 通知失败不影响安装 */ }
}
export function setNotifier(fn) { notifier = typeof fn === 'function' ? fn : null }

export function setEnabled(id, on) {
  const s = scripts.find((x) => x.id === id)
  if (!s) return false
  s.enabled = !!on
  saveIndex()
  return true
}

/**
 * 一个脚本声明的 @connect，归一成人能读的清单（t131 A4：设置页要回答「这个脚本能连哪」）。
 * 通配（* / <all_urls>）单列：它不等于「什么都能连」——运行期按安全策略忽略（t129 A3），
 * 但在列表里必须出现，否则用户会以为脚本根本没写过 @connect。
 */
function connectInfoOf(s) {
  const labels = []
  let wildcard = false
  for (const raw of (s && s.connect) || []) {
    const text = String(raw || '').trim()
    if (!text) continue
    if (text === '*' || text === '<all_urls>') { wildcard = true; continue }
    const d = domainOf(text, { subByDefault: true })
    if (d && d.label && !labels.includes(d.label)) labels.push(d.label)
  }
  return { labels: labels, wildcard: wildcard }
}

export function listScripts() {
  if (!started) loadIndex()
  return scripts.map(function (s) {
    const out = {}
    for (const k of Object.keys(s)) out[k] = s[k]
    out.requires = (s.requires || []).length
    // 只给「这个脚本有哪些菜单」，不暴露「几个页面各注册了一份」
    out.menus = latestMenus(s.id)
    // t131 A4：设置页要能显示「授权域」与「通配被忽略」两件事。放服务端算，避免渲染层
    // 再实现一遍 domainOf 的裸域/端口语义（两处实现必漂）。
    const ci = connectInfoOf(s)
    out.connectDomains = ci.labels
    out.connectWildcard = ci.wildcard
    return out
  })
}

/* ---------------- 页面 bootstrap（同步） ---------------- */

function readScript(id) {
  if (builtinCode.has(id)) return builtinCode.get(id)
  if (codeCache.has(id)) return codeCache.get(id)
  try {
    const text = fs.readFileSync(path.join(dirs().base, id + '.js'), 'utf8')
    codeCache.set(id, text)
    return text
  } catch (e) { return null }
}

export function bootstrap(href) {
  if (!started) loadIndex()
  const out = []
  for (const s of scripts) {
    if (!s.enabled) continue
    if (!scriptMatches(s, href)) continue
    const code = readScript(s.id)
    if (!code) continue
    const deps = []
    for (const url of s.requires || []) {
      const key = sha1(url)
      let text = depCache.get(key)
      if (text == null) {
        try { text = fs.readFileSync(path.join(dirs().deps, key + '.js'), 'utf8'); depCache.set(key, text) } catch (e) { text = null }
      }
      if (text) deps.push(text)
    }
    const resources = {}
    const resMap = s.resources || {}
    for (const name of Object.keys(resMap)) {
      const key = 'res-' + sha1(resMap[name])
      let text = depCache.get(key)
      if (text == null) {
        try { text = fs.readFileSync(path.join(dirs().deps, key + '.txt'), 'utf8'); depCache.set(key, text) } catch (e) { text = null }
      }
      if (text) resources[name] = text
    }
    out.push({
      id: s.id,
      name: s.name,
      version: s.version,
      namespace: s.namespace || '',
      description: s.description || '',
      runAt: s.runAt || 'document-end',
      grants: s.grants || [],
      matches: s.matches || [],
      author: s.author || '',
      homepage: s.homepage || '',
      icon: s.icon || '',
      code: code,
      deps: deps,
      resources: resources,
    })
  }
  return out
}

/* ---------------- GM_* 后端 ---------------- */

export function gmGet(scriptId, key, fallback) {
  const k = scriptId + '\n' + key
  return Object.prototype.hasOwnProperty.call(gmStore, k) ? gmStore[k] : fallback
}

export function gmSet(scriptId, key, value) {
  gmStore[scriptId + '\n' + key] = value
  saveGm()
  return true
}

export function gmDel(scriptId, key) {
  delete gmStore[scriptId + '\n' + key]
  saveGm()
  return true
}

/** GM_xmlhttpRequest：用发起页面所在分区的 session 发请求，天然带该容器的 cookie。 */
export async function gmXhr(webContents, details) {
  const d = details || {}
  const method = String(d.method || 'GET').toUpperCase()
  let url = String(d.url || '')
  if (!/^https?:\/\//i.test(url)) throw new Error('只允许 http(s) 请求：' + url)
  // 特权收口（t127）：只有「本页 origin ∪ 窄匹配脚本声明的域」里的地址才允许走这条
  // 通道。这里是 xhr 侧的唯一闸门；download 侧在 ipc/userscript-ipc.js 共用同一判据
  // （只堵一个入口等于没堵，页面照样能让脚本把任意地址读出来 / 落盘）。
  assertTargetAllowed(
    webContents && typeof webContents.getURL === 'function' ? webContents.getURL() : '',
    url,
    'xhr'
  )
  const headers = Object.assign({ 'user-agent': UA }, d.headers || {})
  const opts = { method: method, headers: headers, redirect: 'follow' }
  if (d.data != null && method !== 'GET' && method !== 'HEAD') {
    opts.body = typeof d.data === 'string' ? d.data : JSON.stringify(d.data)
  } else if (d.data != null) {
    try {
      const u = new URL(url)
      const sp = typeof d.data === 'string' ? new URLSearchParams(d.data) : null
      if (sp) { sp.forEach(function (v, k) { u.searchParams.set(k, v) }); url = u.toString() }
    } catch (e) { /* 解析失败就按原样请求 */ }
  }
  const ses = webContents && webContents.session
  const doFetch = ses && ses.fetch ? ses.fetch.bind(ses) : net.fetch
  const res = await doFetch(url, opts)
  const rheaders = {}
  try { res.headers.forEach(function (v, k) { rheaders[k] = v }) } catch (e) { /* 老版本无 forEach */ }
  const binary = d.responseType === 'arraybuffer'
  let body
  if (binary) body = Buffer.from(await res.arrayBuffer()).toString('base64')
  else body = await res.text()
  return {
    status: res.status,
    statusText: res.statusText,
    finalUrl: res.url || url,
    responseHeaders: rheaders,
    contentType: (rheaders['content-type'] || ''),
    responseText: binary ? '' : body,
    response: body,
    binary: binary,
  }
}

/** 记下某个 webContents 最近一次 bootstrap 命中的脚本 id（页面重载会整体覆盖）。 */
export function notePageHits(wcId, ids) {
  const id = Number(wcId) || 0
  if (!id) return
  const set = new Set()
  for (const x of (Array.isArray(ids) ? ids : [])) {
    const s = String(x == null ? '' : x).trim()
    if (s) set.add(s)
  }
  pageHits.set(id, set)
}

/**
 * 这个 scriptId 能不能登记到 wcId 这个页面上（t135 A1）。
 * 判据两道：① 本页 bootstrap 命中清单里有没有它（最准，就是页面真实注入了什么）；
 * ② 退一步看脚本自身的 @match 是否命中本页地址 —— 页面还没 bootstrap 完、或者
 *    bootstrap 之后脚本被启用（命中清单还是旧的空集）时，第二道能兜住正常用法。
 * 为什么要看 enabled：停用的脚本其页面闭包不会执行，但旧代码可能还在跑；停用后
 * 再注册菜单不该被当成合法归属，也不该继续出现在壳侧菜单里。
 * 返回 { ok, reason }，reason 是给 console.warn 用的人话 —— 别在调用方另造一套文案。
 */
export function canRegisterMenu(scriptId, wcId, href) {
  const sid = String(scriptId == null ? '' : scriptId).trim()
  if (!sid) return { ok: false, reason: '缺少 scriptId' }
  // 索引没加载过就按需加载：bootstrap 之前也可能有脚本抢先注册菜单。
  try { if (!started) loadIndex() } catch (e) { /* 读盘失败按「不认识这个脚本」处理 */ }
  const s = (scripts || []).find((x) => x.id === sid)
  if (!s) return { ok: false, reason: '没有这个脚本：' + sid }
  if (!s.enabled) return { ok: false, reason: '脚本已停用：' + (s.name || sid) }
  const hits = pageHits.get(Number(wcId) || 0)
  if (hits && hits.has(sid)) return { ok: true, reason: '' }
  const url = String(href == null ? '' : href)
  if (url && scriptMatches(s, url)) return { ok: true, reason: '' }
  return { ok: false, reason: '脚本不在本页注入范围（' + (s.name || sid) + ' 的 @match 不含本页）' }
}

// 菜单项记在「哪个 webContents 注册的」名下：脚本的 fn 是页面主世界里的闭包，
// 只有那个页面能执行，主进程只负责转达点击。
export function clearMenusOf(wcId) {
  const id = Number(wcId) || 0
  if (!id) return
  for (const k of Object.keys(menuCommands)) {
    const kept = menuCommands[k].filter((m) => m.wcId !== id)
    // 清空就删键：以前留一个空数组，脚本卸载后这里还挂着一个「有这个脚本」的假象，
    // 排查「为什么设置页还有空分组」时很费劲。
    if (kept.length) menuCommands[k] = kept
    else delete menuCommands[k]
  }
  // 页面没了，命中清单也不再指向任何页面（webContents.id 不会复用给另一个页面）。
  pageHits.delete(id)
}

/**
 * 把某个页面的菜单登记和它的生命周期绑在一起。
 * 为什么不挂在「视图销毁」的业务点上：页面有 5 条互不相同的死法——
 * 标签关闭（view-host.js:641-650）、侧栏站点切换（sidebar.js:724-727 / :743-746）、
 * 侧栏宿主销毁（sidebar.js:1046-1051）、
 * 渲染进程崩溃（这种情况下没有任何业务代码会执行）。
 * 逐个补漏迟早漏一个，而 'destroyed' 是 Electron 对「这个页面已经不在了」给出的唯一统一信号。
 * 绑定失败也不影响正确性：latestMenus() 的聚合去重仍然兜得住。
 */
export function watchMenuOwner(wc) {
  try {
    if (!wc || wc.__fxkMenuWatched) return
    wc.__fxkMenuWatched = true
    const id = Number(wc.id) || 0
    if (!id) return
    wc.once('destroyed', () => { clearMenusOf(id) })
  } catch (e) { /* 绑不上只影响清理及时性，不影响菜单使用 */ }
}

export function registerMenu(scriptId, name, wcId, menuId) {
  const list = menuCommands[scriptId] || (menuCommands[scriptId] = [])
  const mid = String(menuId == null ? '' : menuId).trim()
  const owner = Number(wcId) || 0
  const label = String(name == null ? '' : name)
  // 有 menuId 就按 (wcId, menuId) 认身份；没有则退回 (wcId, name)，
  // 兼容没声明 menuId 的第三方脚本（它们通常文案固定，按名字去重不会累加）。
  const at = mid
    ? list.findIndex((m) => m.wcId === owner && m.menuId === mid)
    : list.findIndex((m) => m.wcId === owner && !m.menuId && m.name === label)
  if (at >= 0) {
    // 同一个菜单项被重新注册 = 页面把新状态写进了文案（「当前开/关」），
    // 只更新显示名与时间序，绝不新增条目。
    list[at].name = label
    list[at].seq = ++menuSeq
    return list[at].id
  }
  const id = scriptId + ':' + (++menuSeq)
  list.push({ id: id, menuId: mid, name: label, wcId: owner, seq: menuSeq })
  return id
}

/**
 * 设置页要的那一份「菜单清单」：按身份分组，每组取最近一次注册的显示文案。
 * 为什么取最近一次：内置脚本的文案带「（当前开/关）」，最近注册的那份才反映真实状态；
 * 分组顺序按首次出现的位置（Map 保持插入序），重建列表时按钮不会乱跳。
 */
export function latestMenus(scriptId) {
  const list = menuCommands[scriptId] || []
  const byKey = new Map()
  for (const m of list) {
    const key = m.menuId ? 'id:' + m.menuId : 'name:' + m.name
    const prev = byKey.get(key)
    if (!prev || (m.seq || 0) >= (prev.seq || 0)) byKey.set(key, m)
  }
  const out = []
  for (const m of byKey.values()) out.push({ id: m.id, menuId: m.menuId || '', name: m.name })
  return out
}

/**
 * 找到「这次点击该打到哪个页面」的菜单记录。
 * spec 兼容旧写法（直接传 name 字符串）。查找顺序：
 *   ① 指定 wcId + menuId（渲染层知道具体页面时）
 *   ② 候选页面（当前活动容器的页面）+ menuId
 *   ③ 任意页面的同 menuId
 *   ④ 以上都未命中，退到 name 精确匹配（没声明 menuId 的老脚本）
 * 为什么要精确到 wcId：多个容器同时开着同一个脚本时，每个页面各注册一份，
 * 只按名字找第一条会把点击打到别的容器里（在 A 容器点「字段解锁」，B 容器跟着变）。
 */
export function findMenu(scriptId, spec) {
  const opt = typeof spec === 'string' ? { name: spec } : (spec || {})
  const list = menuCommands[scriptId] || []
  if (!list.length) return null
  const mid = String(opt.menuId == null ? '' : opt.menuId).trim()
  const name = String(opt.name == null ? '' : opt.name)
  const wcId = Number(opt.wcId) || 0
  const prefer = Array.isArray(opt.preferWcIds)
    ? opt.preferWcIds.map((x) => Number(x) || 0).filter(Boolean)
    : []
  const find = (fn) => list.find(fn) || null
  let hit = null
  if (mid) {
    if (wcId) hit = find((m) => m.wcId === wcId && m.menuId === mid)
    if (!hit) for (const id of prefer) { hit = find((m) => m.wcId === id && m.menuId === mid); if (hit) break }
    if (!hit) hit = find((m) => m.menuId === mid)
  }
  if (!hit && name) {
    if (wcId) hit = find((m) => m.wcId === wcId && m.name === name)
    if (!hit) for (const id of prefer) { hit = find((m) => m.wcId === id && m.name === name); if (hit) break }
    if (!hit) hit = find((m) => m.name === name)
  }
  return hit
}

export function menusOf(scriptId) {
  return menuCommands[scriptId] || []
}
