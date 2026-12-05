// 悬停链接按空格直接轻预览（Glance） + 取消空格默认下滑网页
// 挂在 webview-preload.cjs 里（也用于 Glance 预览页自身，方便再按一次空格关闭）。
//
// 安全边界：
// 1. 在输入框、文本域、富文本/代码编辑器、按钮、下拉框等交互控件里绝不拦截空格；
// 2. 页面正在播放或悬停在音视频播放器（video/audio）上时不拦截空格，保留空格暂停/播放习惯；
// 3. 鼠标悬停在有效 http(s):// 链接上按空格 → 拦截默认下滑并立刻打开 Glance 轻预览；
// 4. 鼠标未悬停在链接上（且非输入/媒体控件）按空格 → 阻止浏览器默认向下滚动一屏，
//    同时通知主进程：若此刻正处于 Glance 预览页内则顺手关闭预览（与 macOS Quick Look 一致）。
const { ipcRenderer } = require('electron')

;(function initGlanceSpace () {
  if (typeof window === 'undefined' || window.__fxkGlanceSpace) return
  window.__fxkGlanceSpace = true

  let lastX = -1
  let lastY = -1
  let lastHoverEl = null

  function resolveHttpUrl (raw) {
    const s = String(raw || '').trim()
    if (!s || s === '#' || /^javascript:/i.test(s) || /^mailto:/i.test(s) || /^tel:/i.test(s)) return ''
    try {
      const full = new URL(s, window.location.href).href
      return /^https?:\/\//i.test(full) ? full : ''
    } catch {
      return ''
    }
  }

  function isFxiaokeHost () {
    try {
      if (/(^|\.)fxiaoke\.com$/i.test(window.location.hostname || '')) return true
      return !!document.querySelector('.j-icon-newtab, .fx-icon-newtab, .j-show-lookup')
    } catch { return false }
  }

  function fxiaokeDetailUrl (apiName, dataId) {
    const obj = String(apiName || '').trim()
    const id = String(dataId || '').trim()
    if (!obj || !id || id.length < 6 || /\s/.test(id)) return ''
    try {
      return new URL(
        `/XV/UI/Home?noheader=1&notopnav=0#objdetail/${encodeURIComponent(obj)}/${encodeURIComponent(id)}`,
        window.location.origin
      ).href
    } catch {
      return ''
    }
  }

  function fxiaokeAttrsUrl (node) {
    if (!node || typeof node.getAttribute !== 'function') return ''
    const apiName = node.getAttribute('data-apiname') || node.getAttribute('data-object-api-name') || node.getAttribute('data-objectapiname') || ''
    const dataId = node.getAttribute('data-id') || node.getAttribute('data-dataid') || node.getAttribute('data-data-id') || ''
    return fxiaokeDetailUrl(apiName, dataId)
  }

  function siblingNewtabUrl (node) {
    if (!node) return ''
    for (const sib of [node.nextElementSibling, node.previousElementSibling]) {
      if (!sib || sib.tagName !== 'A') continue
      const cls = String(sib.className || '')
      if (/j-icon-newtab|fx-icon-newtab/i.test(cls) || sib.getAttribute('target') === '_blank') {
        const u = resolveHttpUrl(sib.getAttribute('href'))
        if (u) return u
      }
    }
    return ''
  }

  function dataAttrUrl (node) {
    if (!node || typeof node.getAttribute !== 'function') return ''
    for (const attr of ['data-href', 'data-url', 'data-link']) {
      const raw = (node.getAttribute(attr) || '').trim()
      if (!raw) continue
      if (/^(?:https?:\/\/|\/|#)/i.test(raw)) {
        const u = resolveHttpUrl(raw)
        if (u) return u
      }
    }
    return ''
  }

  function extractHttpUrl (el) {
    if (!el || typeof el.closest !== 'function') return ''
    const fxk = isFxiaokeHost()

    // 1. 标准 <a href="..."> 与 SPA 封装的 <a href="javascript:;">
    const a = el.closest('a')
    if (a) {
      const direct = resolveHttpUrl(a.getAttribute('href'))
      if (direct) return direct
      // 紧邻的新页签图标链接（如纷享关联字段 <a class="j-show-lookup"> 旁边的 <a class="j-icon-newtab">）
      const sib = siblingNewtabUrl(a)
      if (sib) return sib
      // 纷享关联字段自身的 data-apiname + data-id（即使详情抽屉里没放 .j-icon-newtab 也能预览）
      if (fxk) {
        const built = fxiaokeAttrsUrl(a)
        if (built) return built
      }
      const fromData = dataAttrUrl(a)
      if (fromData) return fromData
      // 父容器里只有一个配套的新页签图标链接
      const p = a.parentElement
      if (p && p.querySelectorAll('a.j-show-lookup').length <= 1) {
        const iconA = p.querySelector('a.j-icon-newtab[href], a.fx-icon-newtab[href]')
        if (iconA) {
          const u = resolveHttpUrl(iconA.getAttribute('href'))
          if (u) return u
        }
      }
    }

    // 2. 纷享销客非 <a> 封装元素：
    //    - 带 data-apiname + data-id 的关联元素（排除 j-show-rel 相关列表图标）
    //    - 主属性单元格（如 <div class="tb-cell main755-name">订单号<a class="j-icon-newtab" href="..."></a></div>）
    if (fxk) {
      const refEl = el.closest('[data-apiname][data-id], [data-object-api-name][data-data-id], [data-objectapiname][data-dataid]')
      if (refEl && !refEl.classList?.contains('j-show-rel')) {
        const sib = siblingNewtabUrl(refEl)
        if (sib) return sib
        const built = fxiaokeAttrsUrl(refEl)
        if (built) return built
      }
      const cell = el.closest('.tb-cell, .j-td, .lookup-item, .object-reference, [class*="lookup"], [class*="relation"]')
      if (cell && cell.querySelectorAll('a.j-show-lookup').length <= 1) {
        const newtabs = cell.querySelectorAll('a.j-icon-newtab[href], a.fx-icon-newtab[href]')
        if (newtabs.length === 1) {
          const u = resolveHttpUrl(newtabs[0].getAttribute('href'))
          if (u) return u
        }
      }
    }

    // 3. 通用站点：带明确链接语义（role="link" 或手型指针）且含 data-href / data-url 的封装元素
    const linkLike = el.closest('[role="link"][data-href], [role="link"][data-url], [data-href], [data-url]')
    if (linkLike && linkLike.tagName !== 'A') {
      const isRoleLink = linkLike.getAttribute('role') === 'link'
      let isPointer = false
      if (!isRoleLink) {
        try { isPointer = window.getComputedStyle(linkLike).cursor === 'pointer' } catch {}
      }
      if (isRoleLink || isPointer) {
        const u = dataAttrUrl(linkLike)
        if (u) return u
      }
    }

    return ''
  }

  function currentHoveredUrl () {
    // 优先查当前指针坐标下的真实最顶层元素（页面滚动后仍准确）
    if (lastX >= 0 && lastY >= 0 && typeof document.elementsFromPoint === 'function') {
      try {
        const els = document.elementsFromPoint(lastX, lastY)
        for (const el of els) {
          const u = extractHttpUrl(el)
          if (u) return u
        }
      } catch {}
    }
    if (lastHoverEl && lastHoverEl.isConnected) {
      const u = extractHttpUrl(lastHoverEl)
      if (u) return u
    }
    try {
      const hovered = document.querySelectorAll('a[href]:hover, a.j-show-lookup:hover, .tb-cell:hover')
      if (hovered && hovered.length) {
        for (let i = hovered.length - 1; i >= 0; i--) {
          const u = extractHttpUrl(hovered[i])
          if (u) return u
        }
      }
    } catch {}
    return ''
  }

  function isEditableOrInteractive (node) {
    let el = node && node.nodeType === 1 ? node : node?.parentElement
    if (!el) return false
    const tag = (el.tagName || '').toUpperCase()
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'OPTION') {
      return true
    }
    if (el.isContentEditable) return true
    if (typeof el.closest === 'function') {
      if (el.closest('input,textarea,select,button,summary,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],[role="textbox"],[role="combobox"],[role="searchbox"],[role="button"],[role="slider"],[role="menuitem"],.cm-editor,.monaco-editor,.CodeMirror,.ProseMirror,.ql-editor')) {
        return true
      }
    }
    return false
  }

  function isMediaActive (target) {
    const el = target && target.nodeType === 1 ? target : target?.parentElement
    if (el && typeof el.closest === 'function' && el.closest('video,audio,.xgplayer,.bpx-player-container,.html5-video-player')) {
      return true
    }
    try {
      for (const m of document.querySelectorAll('video,audio')) {
        if (!m.paused && !m.ended) return true
      }
    } catch {}
    return false
  }

  window.addEventListener('pointermove', (e) => {
    lastX = e.clientX
    lastY = e.clientY
    lastHoverEl = e.target && e.target.nodeType === 1 ? e.target : (e.target?.parentElement || null)
  }, { passive: true, capture: true })

  window.addEventListener('mouseover', (e) => {
    const el = e.target && e.target.nodeType === 1 ? e.target : (e.target?.parentElement || null)
    if (el) lastHoverEl = el
  }, { passive: true, capture: true })

  window.addEventListener('pointerleave', () => {
    lastHoverEl = null
  }, { passive: true })

  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' && e.key !== ' ') return
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing || e.repeat) return

    // 在输入框 / 编辑器 / 按钮里，完全放行空格，绝不干扰输入与控件操作
    if (isEditableOrInteractive(e.target) || isEditableOrInteractive(document.activeElement)) return

    const url = currentHoveredUrl()
    if (url) {
      // 悬停在有效链接上按空格：阻止页面下滑并立刻弹出 Glance 轻预览
      e.preventDefault()
      e.stopImmediatePropagation()
      try { void ipcRenderer.invoke('fxk:glance:space-key', { url }) } catch {}
      return
    }

    // 未悬停在链接上：若正在播视频/焦在播放器上，保留空格暂停播放；否则取消浏览器默认空格下滑
    if (isMediaActive(e.target) || isMediaActive(document.activeElement)) return
    e.preventDefault()
    try { void ipcRenderer.invoke('fxk:glance:space-key', { url: '' }) } catch {}
  }, true)
})()
