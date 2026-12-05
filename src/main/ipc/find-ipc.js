// 页内查找回执（浏览器内核侧）。
// 为什么放在主进程：<webview> 元素上的 'found-in-page' 事件在本机 Electron 44 收不到
// （元素上是死事件），只有 guest webContents 上才有。所以渲染层把 webContents id 传上来，
// 主进程执行 findInPage，再把每一次 found-in-page 结果按 id 转回宿主窗口。
import { EDITOR_LIST, EDITOR_GOTO } from './editor-scripts.js'

const hooked = new Set()

// 代码编辑器（Ace / Monaco）全文搜索。
// 为什么需要另一条通路：应用的查找栏走 findInPage，搜的是 DOM 里已渲染的文字；而 Monaco / Ace
// 是虚拟滚动，一个几千行的 APL 函数只渲染眼前几十行，findInPage 等于只能搜到这一段（用户反馈
// 「内置编译器只能搜索到当前页面可见的内容」）。所以只要页面上有编辑器实例，就直接调编辑器
// 自己的搜索 API：全文命中、自动滚动到命中处、给出 x/N。
const EDITOR_FIND = `(function (q, forward, findNext) {
  try {
    var needle = String(q || '')
    if (!needle) return { ok: false, reason: 'empty' }
    var low = needle.toLowerCase()
    function countIn(text) {
      var hay = String(text || '').toLowerCase(), n = 0, i = 0
      while ((i = hay.indexOf(low, i)) !== -1) { n++; i += low.length }
      return n
    }
    // ---- Ace 1.x ----
    var el = document.querySelector('.ace_editor')
    if (el && window.ace && typeof window.ace.edit === 'function') {
      var ed = window.ace.edit(el)
      if (ed && ed.session && ed.session.getValue) {
        var text = ed.session.getValue()
        var total = countIn(text)
        if (!findNext) { try { ed.clearSelection(); ed.moveCursorTo(0, 0) } catch (e) {} }
        var range = ed.find(needle, { backwards: !forward, wrap: true, caseSensitive: false, wholeWord: false, regExp: false })
        var idx = 0
        if (range && range.start) {
          var lines = String(text).split('\\n')
          var pre = lines.slice(0, range.start.row).join('\\n')
          if (range.start.row > 0) pre += '\\n'
          pre += String(lines[range.start.row] || '').slice(0, range.start.column)
          idx = countIn(pre) + 1
        }
        return { ok: true, kind: 'ace', matches: total, index: Math.min(idx || 1, total || 1) }
      }
    }
    // ---- Monaco ----
    if (window.monaco && window.monaco.editor && typeof window.monaco.editor.getEditors === 'function') {
      var eds = window.monaco.editor.getEditors().filter(function (e) { return e && e.getModel && e.getModel() })
      if (eds.length) {
        var m = eds[0]
        var model = m.getModel()
        var ms = model.findMatches(needle, false, false, false, null, false) || []
        var total = ms.length
        if (!total) return { ok: true, kind: 'monaco', matches: 0, index: 0 }
        var cur = m.getSelection ? m.getSelection() : null
        var at = 0
        if (findNext && cur) {
          for (var k = 0; k < ms.length; k++) {
            var r0 = ms[k].range
            var after = r0.startLineNumber > cur.startLineNumber ||
              (r0.startLineNumber === cur.startLineNumber && r0.startColumn > cur.startColumn)
            if (forward) { if (after) { at = k; break } }
            else if (!after) { at = k }
          }
        }
        var r = ms[at].range
        try { m.setSelection(r); m.revealRangeInCenter(r) } catch (e) {}
        return { ok: true, kind: 'monaco', matches: total, index: at + 1 }
      }
    }
    return { ok: false, reason: 'no-editor' }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  }
})(`

export function registerFindIpc({ ipcMain, webContents, getWindow, editorFindMode, viewHost, getManager }) {
  function resolveWc (p = {}) {
    let id = Number(p.wcId) || 0
    if (!id && p.tabId && viewHost) {
      id = Number(viewHost.webContentsIdOf(p.tabId)) || 0
    }
    if (!id && getManager) {
      const m = getManager()
      const c = m?.activeId ? m.get(m.activeId) : null
      if (c?.activeTabId) id = Number(m.webContentsIdOf(c.activeTabId)) || 0
    }
    if (!id) return null
    const wc = webContents.fromId(id)
    return wc && !wc.isDestroyed() ? wc : null
  }

  function hook(wc) {
    if (!wc || wc.isDestroyed() || hooked.has(wc.id)) return
    hooked.add(wc.id)
    wc.on('found-in-page', (_e, result) => {
      try {
        if (result && result.finalUpdate) console.log('[find] final', wc.id, result.matches)
        const host = wc.hostWebContents && !wc.hostWebContents.isDestroyed()
          ? wc.hostWebContents
          : getWindow()?.webContents
        host?.send('fxk:find-result', { id: wc.id, result })
      } catch (e) { console.log('[find] forward', e?.message) }
    })
    wc.once('destroyed', () => hooked.delete(wc.id))
  }

  ipcMain.handle('fxk:find:run', (_e, p = {}) => {
    try {
      const wc = resolveWc(p)
      if (!wc) return { ok: false, error: 'no-webcontents' }
      hook(wc)
      const requestId = wc.findInPage(String(p.text || ''), p.options || {})
      return { ok: true, requestId, wcId: wc.id }
    } catch (e) { return { ok: false, error: e?.message || String(e) } }
  })

  ipcMain.handle('fxk:find:stop', (_e, p = {}) => {
    try {
      const wc = resolveWc(p)
      if (wc) wc.stopFindInPage(p.action || 'clearSelection')
      return { ok: true }
    } catch (e) { return { ok: false, error: e?.message || String(e) } }
  })

  // 编辑器内全文搜索：命中就由编辑器自己滚动/选中，返回 x/N 给查找栏
  ipcMain.handle('fxk:find:editor', async (_e, p = {}) => {
    try {
      const wc = resolveWc(p)
      if (!wc) return { ok: false, reason: 'no-webcontents' }
      const mode = typeof editorFindMode === 'function' ? editorFindMode() : 'editor'
      if (mode === 'app') return { ok: false, reason: 'disabled' }
      const q = String(p.text || '')
      if (!q) return { ok: false, reason: 'empty' }
      const code = EDITOR_FIND + JSON.stringify(q) + ',' + (p.forward === false ? 'false' : 'true') + ',' + (p.findNext ? 'true' : 'false') + ')'
      const out = await wc.executeJavaScript(code, true)
      return out && typeof out === 'object' ? out : { ok: false, reason: 'bad-result' }
    } catch (e) { return { ok: false, reason: e?.message || String(e) } }
  })

  // 编辑器全文搜索的结果列表：返回每一条命中（行号 + 行文本 + 行内位置），
  // 前端渲染成可点的清单，点一条就跳到那一条。
  ipcMain.handle('fxk:find:editorList', async (_e, p = {}) => {
    try {
      const wc = resolveWc(p)
      if (!wc) return { ok: false, reason: 'no-webcontents' }
      const mode = typeof editorFindMode === 'function' ? editorFindMode() : 'editor'
      if (mode === 'app') return { ok: false, reason: 'disabled' }
      const q = String(p.text || '')
      if (!q) return { ok: false, reason: 'empty' }
      const code = EDITOR_LIST + JSON.stringify(q) + ',' + (Number(p.limit) || 300) + ')'
      const out = await wc.executeJavaScript(code, true)
      return out && typeof out === 'object' ? out : { ok: false, reason: 'bad-result' }
    } catch (e) { return { ok: false, reason: e?.message || String(e) } }
  })

  // 跳到某一条命中（列表点击 / 上下键）
  ipcMain.handle('fxk:find:editorGoto', async (_e, p = {}) => {
    try {
      const wc = resolveWc(p)
      if (!wc) return { ok: false, reason: 'no-webcontents' }
      const code = EDITOR_GOTO + (Number(p.line) || 0) + ',' + (Number(p.col) || 0) + ',' + (Number(p.len) || 1) + ')'
      const out = await wc.executeJavaScript(code, true)
      return out && typeof out === 'object' ? out : { ok: false, reason: 'bad-result' }
    } catch (e) { return { ok: false, reason: e?.message || String(e) } }
  })

  return { hook }
}
