// 站点补丁宿主：document-start 阶段向主进程要「当前地址的补丁脚本」，再注入页面主世界。
// 为什么必须在主世界：补丁要 hook 页面的 fetch / XHR，隔离世界看不到页面的网络请求。
const { ipcRenderer, webFrame } = require('electron')

function warn() {
  try { console.warn.apply(console, ['[site-fix]'].concat([].slice.call(arguments))) } catch (e) { /* ignore */ }
}

function boot() {
  const href = String(location.href || '')
  if (!/^https?:/i.test(href)) return
  let list = []
  try {
    // 同步：document-start 阶段没有等异步的余地
    list = ipcRenderer.sendSync('fxk:site-fix', { href: href }) || []
  } catch (e) {
    warn('取补丁失败：', e)
    return
  }
  if (!list.length) return
  for (const s of list) {
    try {
      const p = webFrame.executeJavaScript(String(s.code || '') + '\n//# sourceURL=fxk-site-fix://' + s.id + '.js')
      if (p && typeof p.catch === 'function') p.catch((e) => warn('执行失败 ' + s.id + '：', e))
    } catch (e) {
      warn('执行失败 ' + s.id + '：', e)
    }
  }
}

try { boot() } catch (e) { warn('宿主启动失败：', e) }
