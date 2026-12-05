// 编辑器焦点上报：把「焦点是不是落在网页里的代码编辑器里」告诉主进程。
//
// 为什么需要：应用层 ⌘F 是自己实现的查找栏（主进程 findInPage），而 Chromium 的 findInPage
// 只搜**当前 DOM 里已渲染**的文字。Monaco / CodeMirror / Ace 都是虚拟滚动，一个几千行的
// 函数只渲染可见的那几十行 —— 于是用户在内置编译器里按 ⌘F，只能搜到眼前看得见的几行，
// 而编辑器自己的搜索面板（能搜全文）又被应用的键位拦截吃掉了。
//
// 所以这里只上报「焦点在编辑器容器内」这一件事，主进程据此把 ⌘F 交还给页面自带的搜索面板。
// 判断刻意只看祖先链上的编辑器容器：普通 input / textarea（登录框、搜索框）不算编辑器，
// 在那里按 ⌘F 仍然打开应用查找栏，行为不变。
const { ipcRenderer } = require('electron')

const EDITOR_SEL = [
  '.monaco-editor',      // VS Code / Monaco（纷享 APL 编辑器、各类在线 IDE）
  '.cm-editor',          // CodeMirror 6
  '.CodeMirror',         // CodeMirror 5
  '.ace_editor',         // Ace
  '.ace_text-layer',
  '[data-editor]',       // 自研封装常留这个属性
  '[class*="codemirror" i]',
  // 自研编辑器太多（纷享 APL、各种在线 IDE 都是自己封装的），最后兜一层：
  // 多行输入域（textarea / contenteditable）里的 ⌘F 也交给页面 —— 这类位置几乎都是代码/长文本，
  // 应用的 findInPage 只搜得到已渲染的行。普通单行 input 不算（登录框里 ⌘F 仍开应用查找栏）。
  'textarea',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
].join(',')

let last = ''

function editorHost(el) {
  let n = el
  for (let i = 0; n && n.nodeType === 1 && i < 40; i++) {
    try {
      if (n.matches && n.matches(EDITOR_SEL)) return n
    } catch {}
    n = n.parentElement
  }
  return null
}

function report() {
  let sig = 'n'
  let kind = ''
  try {
    const el = document.activeElement
    if (el && el !== document.body && el !== document.documentElement) {
      const host = editorHost(el)
      if (host) {
        kind = String(host.className || 'editor').split(/\s+/)[0].slice(0, 40)
        sig = 'y:' + kind
      }
    }
  } catch {}
  if (sig === last) return
  last = sig
  try { ipcRenderer.send('fxk:editor-focus', { editing: sig !== 'n', kind }) } catch {}
}

try {
  document.addEventListener('focusin', report, true)
  // 焦点离开编辑器时 activeElement 已经变了，等这一轮事件走完再判断
  document.addEventListener('focusout', () => setTimeout(report, 0), true)
  document.addEventListener('mouseup', report, true)
  // 有些编辑器（Monaco）把真实焦点藏在隐藏 textarea 上，点进去后要靠键盘事件补一次
  document.addEventListener('keydown', report, true)
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', report, { once: true })
  else report()
} catch {}
