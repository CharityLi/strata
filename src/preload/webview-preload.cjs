// webview 统一 preload：登录捕获 + 用户脚本宿主。
// 渲染层只认一个 preload URL（见 index.html 里 wv.setAttribute('preload', …)），
// 所以新增的页面级能力都挂在这里，别给 webview 再加第二个 preload —— 一个 webview 只认一个。
//
// 每个 require 单独 try/catch：一个模块炸掉不能拖死另一个，
// 失败原因写到 documentElement 上的 data-fxk-pre-* 属性（隔离世界与主世界都能看到，便于诊断）。
const errs = {}
function flush() {
  try {
    const el = document.documentElement
    if (!el) return
    el.setAttribute('data-fxk-pre', Object.keys(errs).length ? 'err' : 'ok')
    for (const k of Object.keys(errs)) el.setAttribute('data-fxk-pre-' + k, errs[k])
  } catch (e) { /* 标记失败不影响页面 */ }
}

function bootOne(name, mod) {
  try {
    require(mod)
  } catch (e) {
    errs[name] = String((e && (e.stack || e.message)) || e).slice(0, 400)
  }
}

bootOne('lc', './login-capture.cjs')
bootOne('us', './userscript-host.cjs')
bootOne('ef', './editor-focus.cjs')
bootOne('ci', './click-indicator.cjs')
bootOne('sf', './site-fixes.cjs')
bootOne('gs', './glance-space.cjs')

// 仅在内置起始页（file://.../newtab.html）暴露极简搜索引擎同步桥，绝不暴露给外部网页
try {
  if (typeof location !== 'undefined' && location.protocol === 'file:' && /\/newtab\.html$/i.test(location.pathname || '')) {
    const { contextBridge, ipcRenderer } = require('electron')
    contextBridge.exposeInMainWorld('fxkNewtab', {
      setSearchConfig: (patch) => ipcRenderer.invoke('fxk:newtab:searchConfig', patch || {}),
    })
  }
} catch {}

if (document.documentElement) flush()
else document.addEventListener('DOMContentLoaded', flush, { once: true })
