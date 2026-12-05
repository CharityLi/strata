// 用户脚本执行器 preload（注入每个 <webview>）
// 与 src/main/userscripts.js 配对：那边管存储、@match、@require 缓存和 GM 后端；
// 这边负责把脚本真正跑进页面。
//
// 为什么在主世界（page world）执行，而不是 preload 的隔离世界：
// ① 大量现成脚本（LinkSwift 等）依赖 unsafeWindow 读页面自己的全局变量（如网盘页的 yunData），
//    隔离世界读不到页面 JS 变量，跑起来也是残废；Chromium 有 wrappedJSObject，Electron 没有等价物。
// ② 隔离世界里 new Function 执行 UMD 库（jQuery）会拿不到完整的 window.document，实测直接抛
//    TypeError: Cannot read properties of undefined (reading 'createElement')。
// ③ 主世界执行不受页面 CSP 限制（Electron 的 webFrame.executeJavaScript 是内部注入）。
//
// 代价：主世界不能用 ipcRenderer.sendSync，所以 GM_getValue 这类同步 API 落到 localStorage
// （每脚本独立前缀，同步、零 IPC）；跨域请求 / 下载 / 菜单 / 通知这些必须特权的走 contextBridge 桥。
const { ipcRenderer, contextBridge, webFrame } = require('electron')

const TAG = '[userscript]'
let booted = false
let bridged = false

function safeStr(v) {
  try {
    if (v instanceof Error) return v.stack || v.message
    if (typeof v === 'object') return JSON.stringify(v).slice(0, 600)
    return String(v)
  } catch (e) { return Object.prototype.toString.call(v) }
}

function log() {
  try {
    const args = Array.prototype.slice.call(arguments).map(function (a) { return typeof a === 'string' ? a : safeStr(a) })
    console.log.apply(console, [TAG].concat(args))
    ipcRenderer.send('fxk:us:log', { level: 'info', text: args.join(' ') })
  } catch (e) { /* 日志失败不能影响脚本 */ }
}

function warn() {
  try {
    const args = Array.prototype.slice.call(arguments).map(function (a) { return typeof a === 'string' ? a : safeStr(a) })
    console.error.apply(console, [TAG].concat(args))
    ipcRenderer.send('fxk:us:log', { level: 'error', text: args.join(' ') })
  } catch (e) { /* 同上 */ }
}

/* ---------------- 特权桥（暴露给主世界的脚本用） ---------------- */

function exposeBridge() {
  if (bridged) return
  bridged = true
  try {
    contextBridge.exposeInMainWorld('__fxkUsBridge', {
      xhr: (d) => ipcRenderer.invoke('fxk:us:xhr', d || {}),
      download: (d) => ipcRenderer.invoke('fxk:us:download', d || {}),
      // menuId 是脚本声明的稳定身份（GM_registerMenuCommand 第三参 { id }），必须原样上报：
  // 主进程按 (wcId, menuId) 去重与定位，name 只是显示文案（内置脚本会把它写成「当前开/关」）。
  menu: (p) => ipcRenderer.send('fxk:us:menu', {
    id: String((p && p.id) || ''),
    menuId: String((p && p.menuId) || ''),
    name: String((p && p.name) || ''),
  }),
      ran: (p) => ipcRenderer.send('fxk:us:ran', p || {}),
      log: (text) => ipcRenderer.send('fxk:us:log', { level: 'info', text: String(text) }),
      notify: (p) => ipcRenderer.send('fxk:us:notify', { title: String((p && p.title) || ''), text: String((p && p.text) || '') }),
    })
  } catch (e) { warn('桥暴露失败：', e) }
}

/* ---------------- 主世界包裹 ---------------- */

// 生成一段在主世界执行的 IIFE：先装 GM_* 与 unsafeWindow，再跑依赖，最后跑脚本本体。
// 注意所有插值都必须走 JSON.stringify，脚本源码则原样拼接（要能执行，不能转义成字符串字面量）。
function buildMain(s) {
  const meta = {
    script: {
      name: s.name,
      version: s.version,
      namespace: s.namespace || '',
      description: s.description || '',
      matches: s.matches || [],
      grants: s.grants || [],
      runAt: s.runAt || 'document-end',
      author: s.author || '未知',
      homepage: s.homepage || '',
      icon: s.icon || '',
      uuid: s.id,
    },
    scriptHandler: 'FXK 内置脚本宿主',
    version: '0.1.0',
  }
  const prelude = [
    'var __b = window.__fxkUsBridge || {};',
    'var __id = ' + JSON.stringify(s.id) + ';',
    'var __p = "fxk-us:" + __id + ":";',
    'function __g(k, d){ try { var v = localStorage.getItem(__p + k); return v == null ? d : JSON.parse(v) } catch (e) { return d } }',
    'function __s(k, v){ try { localStorage.setItem(__p + k, JSON.stringify(v)) } catch (e) {} }',
    'function __d(k){ try { localStorage.removeItem(__p + k) } catch (e) {} }',
    'function __l(){ var o = []; try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf(__p) === 0) o.push(k.slice(__p.length)) } } catch (e) {} return o }',
    'var GM_info = ' + JSON.stringify(meta) + ';',
    'var GM_getValue = __g, GM_setValue = __s, GM_deleteValue = __d, GM_listValues = __l;',
    'var __res = ' + JSON.stringify(s.resources || {}) + ';',
    'var GM_getResourceText = function (n) { return Object.prototype.hasOwnProperty.call(__res, n) ? __res[n] : null };',
    'var GM_getResourceURL = function (n) { var t = GM_getResourceText(n); return t ? "data:text/plain;charset=utf-8," + encodeURIComponent(t) : null };',
    'var GM_addStyle = function (css) { var el = document.createElement("style"); el.textContent = String(css || ""); var put = function () { (document.head || document.documentElement).appendChild(el) }; if (document.head) put(); else document.addEventListener("DOMContentLoaded", put, { once: true }); return el };',
    'var GM_addElement = function (tag, attrs) { var el = document.createElement(tag); var a = attrs || {}; for (var k in a) { if (k === "textContent") el.textContent = a[k]; else el.setAttribute(k, a[k]) } if (document.body) document.body.appendChild(el); return el };',
    'var GM_setClipboard = function (t) { try { var ta = document.createElement("textarea"); ta.value = String(t); ta.style.position = "fixed"; ta.style.opacity = "0"; (document.body || document.documentElement).appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove() } catch (e) {} };',
    'var GM_openInTab = function (u) { try { return window.open(String(u), "_blank") } catch (e) { return null } };',
    // 第三参是标准 GM_registerMenuCommand 的 opts/accessKey：传对象时取 id 当菜单身份（menuId），
    // 传字符串时是 accessKey（本项目不用），不能当身份。脚本文案里常带「（当前开/关）」，
    // 只有 menuId 才是稳定身份，主进程与设置页都按它去重与定位。
    'var GM_registerMenuCommand = function (name, fn, opts) { var mid = ""; try { mid = (opts && typeof opts === "object") ? String(opts.id || opts.menuId || "") : "" } catch (e) {} try { (window.__fxkUsMenu = window.__fxkUsMenu || []).push({ menuId: mid, name: String(name), fn: fn }) } catch (e) {} try { __b.menu && __b.menu({ id: __id, menuId: mid, name: String(name) }) } catch (e) {} };',
    'var GM_xmlhttpRequest = function (details) { var d = details || {}; var aborted = false; try { __b.xhr && __b.xhr({ method: d.method, url: d.url, headers: d.headers, data: d.data, timeout: d.timeout, responseType: d.responseType }).then(function (r) { if (aborted) return; if (!r || r.error) { d.onerror && d.onerror(r || { error: "request failed" }); return } var resp = { status: r.status, statusText: r.statusText, responseHeaders: r.responseHeaders, responseText: r.responseText, response: r.response, finalUrl: r.finalUrl, readyState: 4 }; d.onload && d.onload(resp) }, function (e) { if (!aborted) d.onerror && d.onerror({ error: String((e && e.message) || e) }) }) } catch (e) {} return { abort: function () { aborted = true; d.onabort && d.onabort() } } };',
    'var GM_download = function (o) { var d = typeof o === "string" ? { url: o } : (o || {}); var start = function () { try { __b.download && __b.download({ url: d.url, name: d.name, referer: location.href, headers: d.headers }).then(function (r) { if (r && (r.ok || r.state === "completed")) { d.onload && d.onload({ filename: r.filename, finalUrl: r.savePath, state: r.state }) } else { d.onerror && d.onerror({ error: String((r && r.error) || "下载失败"), state: (r && r.state) || "failed" }) } }, function (e) { d.onerror && d.onerror({ error: String((e && e.message) || e) }) }) } catch (e) {} }; if (d.onprogress) { try { d.onprogress({ loaded: 0, total: 0 }) } catch (e) {} } start(); return { abort: function () {} } };',
    'var GM_notification = function (o) { var d = typeof o === "string" ? { text: o } : (o || {}); try { __b.notify && __b.notify({ title: d.title, text: d.text }) } catch (e) {} };',
    'var GM_log = function () { try { __b.log && __b.log(Array.prototype.join.call(arguments, " ")) } catch (e) {} };',
    'var unsafeWindow = window;',
  ].join('\n')
  const tail = [
    'try { __b.ran && __b.ran({ id: __id, href: location.href }) } catch (e) {}',
  ].join('\n')
  const deps = (s.deps || []).map(function (code, i) {
    return 'try {\n' + code + '\n} catch (e) { try { __b.log && __b.log("依赖 ' + i + ' 执行失败: " + e) } catch (_) {} }'
  }).join('\n')
  const body = 'try {\n' + String(s.code || '') + '\n} catch (e) { try { __b.log && __b.log("脚本报错: " + ((e && e.stack) || e)) } catch (_) {} }'
  // document-start 阶段主世界的 document 可能还没建出来：jQuery 这类 UMD 库在这里会直接抛
  // TypeError: Cannot read properties of undefined (reading 'createElement')，所以先等
  // document.documentElement 出现（最多 400ms）再跑整体，其余时机保持不变。
  const head = [
    ';(function(){',
    'function __go(){',
  ].join('\n')
  const foot = [
    '}',
    'try {',
    '  if (document && document.documentElement) { __go() }',
    '  else {',
    '    var __n = 0;',
    '    var __iv = setInterval(function () {',
    "      if ((document && document.documentElement) || ++__n > 400) { clearInterval(__iv); try { __go() } catch (e) { console.error('[userscript] 启动失败', e) } }",
    '    }, 1)',
    '  }',
    "} catch (e) { console.error('[userscript] 启动失败', e) }",
    '})();',
    '//# sourceURL=fxk-userscript://' + s.id + '.user.js',
  ].join('\n')
  return [head, prelude, deps, body, tail, foot].join('\n')
}

/* ---------------- 启动 ---------------- */

function mark(k, v) {
  try {
    const el = document.documentElement
    if (el) el.setAttribute('data-fxk-us-' + k, String(v))
  } catch (e) { /* 诊断标记失败不影响脚本 */ }
}

function boot() {
  if (booted) return
  booted = true
  const href = String(location.href || '')
  mark('boot', href.slice(0, 80))
  if (!/^https?:/i.test(href)) return

  let list = []
  try {
    // 同步：document-start 阶段没有等待异步的余地
    list = ipcRenderer.sendSync('fxk:us:bootstrap', { href: href }) || []
  } catch (e) {
    warn('bootstrap 失败：', e)
    return
  }
  mark('matched', list.length)
  log('boot', href, 'matched=' + list.length)
  if (!list.length) return

  exposeBridge()

  for (const s of list) {
    try {
      const code = buildMain(s)
      const p = webFrame.executeJavaScript(code)
      if (p && typeof p.catch === 'function') {
        p.catch(function (e) { warn('主世界执行失败 ' + s.name + '：', e) })
      }
      mark('ran', s.name)
    } catch (e) {
      warn('脚本执行失败 ' + s.name + '：', e)
    }
  }
}

try {
  boot()
} catch (e) {
  warn('宿主启动失败：', e)
}