// 代码编辑器（Ace / Monaco）全文搜索的注入脚本（在页面主世界执行）。
// 为什么单独一个文件：这两段是模板字符串，里面的换行/反斜杠极易写错，
// 独立出来便于 node --check 与单元验证，也避免和 IPC 逻辑混在一起。
//
// EDITOR_LIST：一次扫完整篇，返回每一条命中（行号 + 整行文本 + 行内起点/长度），
//              前端据此渲染「结果列表」，点击可跳转。findInPage 拿不到全文清单。
// EDITOR_GOTO：跳转并选中某一条命中。

export const EDITOR_LIST = `(function (q, limit) {
  try {
    var needle = String(q || '')
    if (!needle) return { ok: false, reason: 'empty' }
    var low = needle.toLowerCase(), LIM = Number(limit) > 0 ? Number(limit) : 300
    var items = [], total = 0
    function take(line, col, text, len) {
      total++
      if (items.length < LIM) items.push({ line: line, col: col, text: String(text || '').slice(0, 500), start: col, len: len })
    }
    var el = document.querySelector('.ace_editor')
    if (el && window.ace && typeof window.ace.edit === 'function') {
      var ed = window.ace.edit(el)
      if (ed && ed.session && ed.session.getValue) {
        var lines = String(ed.session.getValue()).split('\\n')
        for (var i = 0; i < lines.length; i++) {
          var line = lines[i], hay = line.toLowerCase()
          if (hay.indexOf(low) === -1) continue
          var from = 0, p
          while ((p = hay.indexOf(low, from)) !== -1) {
            take(i, p, line, needle.length)
            from = p + Math.max(1, low.length)
          }
        }
        return { ok: true, kind: 'ace', total: total, items: items, truncated: total > items.length, lines: lines.length }
      }
    }
    if (window.monaco && window.monaco.editor && typeof window.monaco.editor.getEditors === 'function') {
      var eds = window.monaco.editor.getEditors().filter(function (e) { return e && e.getModel && e.getModel() })
      if (eds.length) {
        var model = eds[0].getModel()
        var ms = model.findMatches(needle, false, false, false, null, 5000) || []
        for (var k = 0; k < ms.length; k++) {
          var r = ms[k].range
          var ln = r.startLineNumber
          take(ln - 1, r.startColumn - 1, model.getLineContent(ln), r.endColumn - r.startColumn)
        }
        return { ok: true, kind: 'monaco', total: total, items: items, truncated: total > items.length }
      }
    }
    return { ok: false, reason: 'no-editor' }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  }
})(`

export const EDITOR_GOTO = `(function (line, col, len) {
  try {
    line = Number(line) || 0; col = Number(col) || 0; len = Number(len) || 1
    var el = document.querySelector('.ace_editor')
    if (el && window.ace && typeof window.ace.edit === 'function') {
      var ed = window.ace.edit(el)
      if (ed && ed.session) {
        var R = window.ace.require('ace/range').Range
        ed.selection.setRange(new R(line, col, line, col + len))
        ed.scrollToLine(line, false, true, function () {})
        try { ed.focus() } catch (e) {}
        return { ok: true, kind: 'ace' }
      }
    }
    if (window.monaco && window.monaco.editor && typeof window.monaco.editor.getEditors === 'function') {
      var eds = window.monaco.editor.getEditors().filter(function (e) { return e && e.getModel && e.getModel() })
      if (eds.length) {
        var m = eds[0]
        m.setSelection({ startLineNumber: line + 1, startColumn: col + 1, endLineNumber: line + 1, endColumn: col + 1 + len })
        if (m.revealLineInCenter) m.revealLineInCenter(line + 1)
        try { m.focus() } catch (e) {}
        return { ok: true, kind: 'monaco' }
      }
    }
    return { ok: false, reason: 'no-editor' }
  } catch (e) { return { ok: false, reason: String((e && e.message) || e) } }
})(`
