/**
 * Agent 整页接管光效与操作可视化层（cursor.js · Ego 风格全页覆盖）。
 *
 * 视觉结构（全部跑在 closed Shadow DOM + el.style + GPU 合成 WAAPI，零 <style> 绕过站点 CSP）：
 *   1. 整页签覆盖流光（atmWrap）：
 *      - 四边高对比度青蓝内发光 + 整页极淡环境色罩（正文中心通透不挡字，一眼识别接管态）；
 *      - 四边流动光带（top / bottom / left / right）+ 边缘细点阵 + 柔和竖向扫描光幕 + 四角取景角标；
 *      - 支持 paused 状态平滑切琥珀金，支持 exit:true 与壳层同步立即退场。
 *   2. 鼠标指针所处位置（wrap + halo + hl）：
 *      - 高辨识度发光 AI 指针 + 跟随柔光圈 + 目标元素高亮框 + 双层点击扩散涟漪；
 *      - 实时显示鼠标坐标（x, y），无目标矩形的打开/读取/按键/等待等步骤也能立即点亮整页与步骤卡。
 *   3. 操作步骤面板（stepsPanel，页签右下角常驻半透明浮卡，pointer-events:none）：
 *      - 头部显示接管状态、实时指针坐标 (x, y) 与进度（如 3 / 8）；
 *      - 流水区自动展示：已完成步骤（✓）→ 当前执行步骤（▸ 高亮）→ 后续待执行步骤（○ 渐隐）。
 *
 * 性能与安全约束：
 *   - 零 requestAnimationFrame / setInterval / MutationObserver 轮询；
 *   - pointer-events:none，绝不拦截任何点击或滚动；
 *   - document.hidden 时暂停全部动画，切回前台自动恢复；
 *   - 超过 IDLE_MS 无动作或收到 exit:true 时柔和淡出并 cancel 全部动画。
 *
 * 用法：(CURSOR)({
 *   x, y, box:{x,y,w,h}, label, title, value, next, history,
 *   kind, ref, seq, stepIndex, stepTotal, actor, paused, exit, idleMs
 * })
 */
(function (d) {
  var VER = 10
  var KIND = {
    click: '点击', press: '按键', fill: '输入', select: '选择',
    scroll: '滚动', hover: '悬停', upload: '上传', open: '打开',
    read: '读取', wait: '等待', shot: '截图', back: '后退',
    forward: '前进', reload: '刷新', eval: '执行', sleep: '停留',
  }
  var DEFAULT_IDLE_MS = 90000

  function txt(el) {
    if (!el) return ''
    return String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim()
  }

  function looksSel(s) {
    s = String(s || '')
    if (s.length < 2) return false
    return /^[#.\[]/.test(s) || /^[a-z][a-z0-9]*[.#\[]/i.test(s) || /:has\(|:nth-|\[data-/.test(s)
  }

  /** 从元素反查「字段中文名 + 当前值」：纷享表单行是 .f-g-item，标题在 .f-g-item-tit label .f-g-item-span */
  function readable(el) {
    if (!el) return null
    var row = null
    try { row = el.closest ? el.closest('.f-g-item') : null } catch (e) { row = null }
    if (!row) return null
    var name = txt(row.querySelector('.f-g-item-tit label .f-g-item-span'))
    if (!name) return null
    var v = ''
    var hasCtl = false
    var tags = row.querySelectorAll('.selected-panel .tag-box span.name')
    if (tags && tags.length) {
      hasCtl = true
      var arr = []
      for (var i = 0; i < tags.length; i++) {
        var t = txt(tags[i])
        if (t && arr.indexOf(t) < 0) arr.push(t)
      }
      v = arr.join('、')
    }
    var si = row.querySelector('input.j-select-input')
    if (si) { hasCtl = true; if (!v && si.value) v = String(si.value).trim() }
    var taEl = row.querySelector('textarea')
    if (taEl) { hasCtl = true; if (!v && taEl.value) v = String(taEl.value).trim() }
    var inp = row.querySelector('input.j-f-ipt, input.el-input__inner, input.j-search-ipt')
    if (inp) { hasCtl = true; if (!v && inp.value) v = String(inp.value).trim() }
    if (!v && !hasCtl) {
      var plain = row.querySelector('.f-item-inner')
      if (plain) v = txt(plain).slice(0, 40)
    }
    return { name: name, value: v }
  }

  function cnOfApi(api) {
    if (!api) return ''
    var nodes = document.querySelectorAll('[data-apiname]')
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].getAttribute('data-apiname') !== api) continue
      var row = null
      try { row = nodes[i].closest('.f-g-item') } catch (e) { row = null }
      if (!row) continue
      var n = txt(row.querySelector('.f-g-item-tit label .f-g-item-span')) || txt(row.querySelector('.f-g-item-tit'))
      n = String(n).replace(/\*/g, '').trim()
      if (n) return n
    }
    var th = document.querySelector('th[data-name="' + api + '"]')
    if (th) {
      var n2 = txt(th).replace(/\*/g, '').trim()
      if (n2) return n2
    }
    return ''
  }

  function isApiName(s) {
    s = String(s || '').trim()
    if (!/^[A-Za-z][A-Za-z0-9_]{1,60}$/.test(s)) return false
    return /__c$/.test(s) || /^[a-z]/.test(s)
  }

  function humanize(dd) {
    var title = String(dd.title || '').trim()
    var value = String(dd.value == null ? '' : dd.value).trim()
    var raw = String(dd.label || '').trim()
    if (title) return { title: (isApiName(title) && cnOfApi(title)) || title, value: value }
    if (!raw) return { title: '', value: value }
    if (looksSel(raw)) {
      var el = null
      try { el = document.querySelector(raw) } catch (e) { el = null }
      var rd = readable(el)
      if (rd) return { title: rd.name, value: value || rd.value }
      if (el) {
        var own = txt(el) || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || ''
        own = String(own).replace(/\s+/g, ' ').trim().slice(0, 26)
        if (own) return { title: own, value: value }
      }
      return { title: '', value: value }
    }
    return { title: (isApiName(raw) && cnOfApi(raw)) || raw, value: value }
  }

  // 单页签始终只维护一套统一的全页光效 + 光标 + 操作步骤浮卡，
  // 避免短连接 HTTP（conn-xxxxx）或多次操作在同一页签内叠出重影光标与重叠面板。
  var HOST = '__fxk_agent_cursor'
  var S = window.__fxkCursor

  // 如果仅要求退场且宿主不存在，直接跳过避免无谓建 DOM
  if (d && d.exit && (!S || S.__v !== VER)) {
    var staleExit = document.querySelectorAll('[data-fxk-agent-overlay], #__fxk_agent_cursor')
    for (var ei = 0; ei < staleExit.length; ei++) {
      if (staleExit[ei] && staleExit[ei].parentNode) staleExit[ei].parentNode.removeChild(staleExit[ei])
    }
    return 'exited'
  }

  if (!S || S.__v !== VER) {
    var oldNodes = document.querySelectorAll('[data-fxk-agent-overlay], #__fxk_agent_cursor')
    for (var oi = 0; oi < oldNodes.length; oi++) {
      if (oldNodes[oi] && oldNodes[oi].parentNode) oldNodes[oi].parentNode.removeChild(oldNodes[oi])
    }

    var host = document.createElement('div')
    host.id = HOST
    host.setAttribute('aria-hidden', 'true')
    host.setAttribute('data-fxk-agent-overlay', String(VER))
    host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483647;'
    var root = host.attachShadow({ mode: 'closed' })
    var FONT = 'font:500 12px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif;'
    var MONO = 'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;'

    // ==================== 1. 整页签 Ego 风格覆盖流光层 ====================
    var atmWrap = document.createElement('div')
    atmWrap.style.cssText = 'position:fixed;inset:0;pointer-events:none;opacity:0;overflow:hidden;'
      + 'transition:opacity 520ms cubic-bezier(.22,.61,.36,1);will-change:opacity;'

    // 1a. 整页环境光幕 + 多层青蓝内发光边框（中心极淡不挡字，四周流光覆盖整个页签）
    var veil = document.createElement('div')
    veil.style.cssText = 'position:absolute;inset:0;pointer-events:none;opacity:1;will-change:opacity;'
      + 'background:radial-gradient(122% 106% at 50% 48%, rgba(56,189,248,.025) 34%, rgba(59,130,246,.095) 76%, rgba(37,99,235,.22) 100%);'
      + 'box-shadow:inset 0 0 0 2.5px rgba(56,189,248,.84), inset 0 0 28px 4px rgba(59,130,246,.46), inset 0 0 98px 10px rgba(37,99,235,.24);'
      + 'transition:box-shadow 400ms ease, background 400ms ease;'
    atmWrap.appendChild(veil)

    // 1b. 四边流动能量光带（top / bottom / left / right）
    var topBeam = document.createElement('div')
    topBeam.style.cssText = 'position:absolute;left:0;top:0;width:42%;height:3px;pointer-events:none;'
      + 'background:linear-gradient(90deg, rgba(56,189,248,0) 0%, rgba(56,189,248,.92) 35%, rgba(186,230,253,1) 50%, rgba(59,130,246,.92) 65%, rgba(56,189,248,0) 100%);'
      + 'box-shadow:0 0 14px rgba(56,189,248,.85);transform:translate3d(-100%,0,0);will-change:transform;'
    var bottomBeam = document.createElement('div')
    bottomBeam.style.cssText = 'position:absolute;left:0;bottom:0;width:42%;height:3px;pointer-events:none;'
      + 'background:linear-gradient(90deg, rgba(56,189,248,0) 0%, rgba(59,130,246,.92) 35%, rgba(186,230,253,1) 50%, rgba(56,189,248,.92) 65%, rgba(56,189,248,0) 100%);'
      + 'box-shadow:0 0 14px rgba(56,189,248,.85);transform:translate3d(260%,0,0);will-change:transform;'
    var leftBeam = document.createElement('div')
    leftBeam.style.cssText = 'position:absolute;left:0;top:0;width:3px;height:36%;pointer-events:none;'
      + 'background:linear-gradient(180deg, rgba(56,189,248,0) 0%, rgba(56,189,248,.88) 35%, rgba(186,230,253,.96) 50%, rgba(59,130,246,.88) 65%, rgba(56,189,248,0) 100%);'
      + 'box-shadow:0 0 12px rgba(56,189,248,.8);transform:translate3d(0,-100%,0);will-change:transform;'
    var rightBeam = document.createElement('div')
    rightBeam.style.cssText = 'position:absolute;right:0;top:0;width:3px;height:36%;pointer-events:none;'
      + 'background:linear-gradient(180deg, rgba(56,189,248,0) 0%, rgba(59,130,246,.88) 35%, rgba(186,230,253,.96) 50%, rgba(56,189,248,.88) 65%, rgba(56,189,248,0) 100%);'
      + 'box-shadow:0 0 12px rgba(56,189,248,.8);transform:translate3d(0,300%,0);will-change:transform;'
    atmWrap.appendChild(topBeam)
    atmWrap.appendChild(bottomBeam)
    atmWrap.appendChild(leftBeam)
    atmWrap.appendChild(rightBeam)

    // 1c. 边缘细腻 AI 点阵 + 整页柔扫光波（中心 36% 透明，正文阅读无干扰）
    var atm = document.createElement('div')
    atm.style.cssText = 'position:absolute;inset:0;pointer-events:none;'
      + 'background-image:'
      + 'radial-gradient(circle, rgba(56,189,248,.26) 1.15px, rgba(56,189,248,0) 1.55px);'
      + 'background-size:22px 22px;background-repeat:repeat;'
      + 'mask-image:radial-gradient(ellipse 84% 84% at 50% 50%, transparent 36%, #000 94%);'
      + '-webkit-mask-image:radial-gradient(ellipse 84% 84% at 50% 50%, transparent 36%, #000 94%);'

    var sweep = document.createElement('div')
    sweep.style.cssText = 'position:absolute;left:-10%;top:0;width:120%;height:30%;pointer-events:none;'
      + 'background:linear-gradient(to bottom, rgba(56,189,248,0), rgba(56,189,248,.075), rgba(56,189,248,0));'
      + 'transform:translate3d(0,-40%,0);will-change:transform;'
    atmWrap.appendChild(atm)
    atmWrap.appendChild(sweep)

    // 1d. 四角取景角标
    var corners = document.createElement('div')
    corners.style.cssText = 'position:absolute;inset:10px;pointer-events:none;'
    var cornerEls = []
    var cornerDefs = [
      'left:0;top:0;border-left:2px solid rgba(56,189,248,.88);border-top:2px solid rgba(56,189,248,.88);border-top-left-radius:6px;',
      'right:0;top:0;border-right:2px solid rgba(56,189,248,.88);border-top:2px solid rgba(56,189,248,.88);border-top-right-radius:6px;',
      'left:0;bottom:0;border-left:2px solid rgba(56,189,248,.88);border-bottom:2px solid rgba(56,189,248,.88);border-bottom-left-radius:6px;',
      'right:0;bottom:0;border-right:2px solid rgba(56,189,248,.88);border-bottom:2px solid rgba(56,189,248,.88);border-bottom-right-radius:6px;',
    ]
    for (var ci = 0; ci < 4; ci++) {
      var cEl = document.createElement('i')
      cEl.style.cssText = 'position:absolute;width:16px;height:16px;pointer-events:none;'
        + 'filter:drop-shadow(0 0 6px rgba(56,189,248,.75));' + cornerDefs[ci]
      corners.appendChild(cEl)
      cornerEls.push(cEl)
    }
    atmWrap.appendChild(corners)

    // ==================== 2. 指针光晕、目标高亮框与 AI 光标 ====================
    var halo = document.createElement('div')
    halo.style.cssText = 'position:fixed;left:0;top:0;width:140px;height:140px;margin:-70px 0 0 -70px;'
      + 'pointer-events:none;opacity:0;border-radius:50%;'
      + 'background:radial-gradient(circle, rgba(56,189,248,.24) 0%, rgba(59,130,246,.09) 46%, rgba(59,130,246,0) 72%);'
      + 'transition:transform 220ms cubic-bezier(.22,.61,.36,1),opacity 380ms ease;will-change:transform,opacity;'

    var hl = document.createElement('div')
    hl.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;opacity:0;'
      + 'box-sizing:border-box;border:2px solid #38bdf8;border-radius:6px;'
      + 'background:rgba(56,189,248,.07);'
      + 'box-shadow:0 0 0 4px rgba(56,189,248,.20), 0 0 22px rgba(59,130,246,.42);'

    var hlTag = document.createElement('div')
    hlTag.style.cssText = 'position:absolute;left:-2px;top:-22px;padding:1px 6px;border-radius:5px 5px 5px 2px;'
      + 'background:rgba(14,165,233,.94);color:#fff;font-size:10.5px;font-weight:600;white-space:nowrap;'
      + 'max-width:200px;overflow:hidden;text-overflow:ellipsis;display:none;box-shadow:0 2px 8px rgba(0,0,0,.28);' + FONT
    hl.appendChild(hlTag)

    var wrap = document.createElement('div')
    wrap.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;opacity:0;'
      + 'transform:translate3d(-200px,-200px,0);will-change:transform,opacity;'
    var pulse = document.createElement('div')
    pulse.style.cssText = 'position:relative;'

    var arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    arrow.setAttribute('viewBox', '0 0 24 24')
    arrow.setAttribute('width', '26')
    arrow.setAttribute('height', '26')
    arrow.style.cssText = 'position:absolute;left:0;top:0;filter:drop-shadow(0 2px 6px rgba(14,165,233,.65)) drop-shadow(0 1px 2px rgba(0,0,0,.5));'
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', 'M4 2.5 L4 19 L8.2 15 L10.8 21 L13.6 19.7 L11 13.9 L16.4 13.9 Z')
    path.setAttribute('fill', '#ffffff')
    path.setAttribute('stroke', '#0284c7')
    path.setAttribute('stroke-width', '1.6')
    path.setAttribute('stroke-linejoin', 'round')
    arrow.appendChild(path)

    var ring = document.createElement('div')
    ring.style.cssText = 'position:absolute;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;'
      + 'border:2px solid rgba(56,189,248,.96);opacity:0;'
    var ring2 = document.createElement('div')
    ring2.style.cssText = 'position:absolute;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;'
      + 'border:1.5px solid rgba(147,197,253,.85);opacity:0;'

    // 指针旁紧凑动作胶囊（含动作类型 + 目标 + 值 + 实时坐标）
    var tip = document.createElement('div')
    tip.style.cssText = 'position:absolute;left:22px;top:22px;display:flex;align-items:center;gap:6px;'
      + 'max-width:340px;padding:5px 9px 5px 6px;border-radius:999px;'
      + 'background:rgba(11,17,32,.92);'
      + 'box-shadow:0 6px 22px rgba(0,0,0,.36), 0 0 0 1px rgba(56,189,248,.46), 0 0 14px rgba(56,189,248,.18);'
      + 'white-space:nowrap;opacity:0;transition:opacity 160ms ease;' + FONT

    var seqDot = document.createElement('span')
    seqDot.style.cssText = 'flex:0 0 auto;min-width:17px;height:17px;padding:0 4px;border-radius:999px;'
      + 'display:flex;align-items:center;justify-content:center;'
      + 'background:rgba(56,189,248,.22);color:#bae6fd;font-size:10px;font-weight:700;'
    var kindTag = document.createElement('span')
    kindTag.style.cssText = 'flex:0 0 auto;padding:1px 7px;border-radius:999px;'
      + 'background:linear-gradient(135deg,#0ea5e9,#2563eb);color:#fff;font-size:11px;font-weight:600;letter-spacing:.03em;'
    var goalText = document.createElement('span')
    goalText.style.cssText = 'flex:0 1 auto;max-width:130px;overflow:hidden;text-overflow:ellipsis;color:#f8fafc;font-size:12px;font-weight:600;'
    var sep = document.createElement('span')
    sep.textContent = '·'
    sep.style.cssText = 'flex:0 0 auto;color:rgba(255,255,255,.35);font-size:12px;'
    var valText = document.createElement('span')
    valText.style.cssText = 'flex:1 1 auto;max-width:120px;overflow:hidden;text-overflow:ellipsis;color:#7dd3fc;font-size:11.5px;'
    var coordPill = document.createElement('span')
    coordPill.style.cssText = 'flex:0 0 auto;padding:1px 5px;border-radius:5px;background:rgba(255,255,255,.08);'
      + 'color:rgba(186,230,253,.88);font-size:10px;letter-spacing:.01em;' + MONO

    tip.appendChild(seqDot)
    tip.appendChild(kindTag)
    tip.appendChild(goalText)
    tip.appendChild(sep)
    tip.appendChild(valText)
    tip.appendChild(coordPill)

    pulse.appendChild(arrow)
    pulse.appendChild(ring)
    pulse.appendChild(ring2)
    pulse.appendChild(tip)
    wrap.appendChild(pulse)

    // ==================== 3. 页签右下角常驻「操作步骤」浮卡 ====================
    var stepsPanel = document.createElement('div')
    stepsPanel.style.cssText = 'position:fixed;right:16px;bottom:16px;pointer-events:none;opacity:0;'
      + 'display:flex;flex-direction:column;gap:6px;min-width:252px;max-width:340px;'
      + 'padding:9px 11px 10px;border-radius:12px;'
      + 'background:rgba(10,16,30,.90);'
      + 'box-shadow:0 10px 30px rgba(0,0,0,.38), 0 0 0 1px rgba(56,189,248,.42), 0 0 22px rgba(56,189,248,.16);'
      + 'transition:opacity 280ms ease, transform 280ms cubic-bezier(.22,.61,.36,1);'
      + 'transform:translate3d(0,8px,0);' + FONT

    var spHead = document.createElement('div')
    spHead.style.cssText = 'display:flex;align-items:center;gap:7px;padding-bottom:6px;'
      + 'border-bottom:1px solid rgba(148,163,184,.18);min-width:0;'
    var spDot = document.createElement('span')
    spDot.style.cssText = 'flex:0 0 auto;width:8px;height:8px;border-radius:50%;'
      + 'background:#38bdf8;box-shadow:0 0 0 3px rgba(56,189,248,.22), 0 0 10px #38bdf8;'
    var spTitle = document.createElement('span')
    spTitle.textContent = 'Agent 操作步骤'
    spTitle.style.cssText = 'flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'
      + 'color:#f1f5f9;font-size:11.5px;font-weight:600;letter-spacing:.02em;'
    var spCoord = document.createElement('span')
    spCoord.style.cssText = 'flex:0 0 auto;padding:1px 6px;border-radius:5px;background:rgba(56,189,248,.14);'
      + 'color:#7dd3fc;font-size:10px;' + MONO
    var spCount = document.createElement('span')
    spCount.style.cssText = 'flex:0 0 auto;padding:1px 6px;border-radius:999px;background:rgba(255,255,255,.11);'
      + 'color:#e2e8f0;font-size:10px;font-weight:600;' + MONO
    spHead.appendChild(spDot)
    spHead.appendChild(spTitle)
    spHead.appendChild(spCoord)
    spHead.appendChild(spCount)

    var spList = document.createElement('div')
    spList.style.cssText = 'display:flex;flex-direction:column;gap:3px;min-width:0;'

    stepsPanel.appendChild(spHead)
    stepsPanel.appendChild(spList)

    root.appendChild(atmWrap)
    root.appendChild(halo)
    root.appendChild(hl)
    root.appendChild(wrap)
    root.appendChild(stepsPanel)
    document.documentElement.appendChild(host)

    var lastX = null, lastY = null
    var tHL = 0, tIdle = 0
    var anims = []
    var engaged = false
    var isPaused = false
    var localHistory = [] // [{ seq, kind, text }]
    var lastCurrentSig = ''

    function applyPalette(paused) {
      isPaused = !!paused
      if (isPaused) {
        veil.style.background = 'radial-gradient(122% 106% at 50% 48%, rgba(251,191,36,.025) 34%, rgba(245,158,11,.10) 76%, rgba(217,119,6,.22) 100%)'
        veil.style.boxShadow = 'inset 0 0 0 2.5px rgba(251,191,36,.84), inset 0 0 28px 4px rgba(245,158,11,.42), inset 0 0 98px 10px rgba(217,119,6,.22)'
        spDot.style.background = '#f59e0b'
        spDot.style.boxShadow = '0 0 0 3px rgba(245,158,11,.24), 0 0 10px #f59e0b'
        stepsPanel.style.boxShadow = '0 10px 30px rgba(0,0,0,.38), 0 0 0 1px rgba(245,158,11,.46), 0 0 20px rgba(245,158,11,.18)'
        kindTag.style.background = 'linear-gradient(135deg,#f59e0b,#d97706)'
        path.setAttribute('stroke', '#d97706')
        for (var i = 0; i < cornerEls.length; i++) cornerEls[i].style.borderColor = 'rgba(251,191,36,.88)'
      } else {
        veil.style.background = 'radial-gradient(122% 106% at 50% 48%, rgba(56,189,248,.025) 34%, rgba(59,130,246,.095) 76%, rgba(37,99,235,.22) 100%)'
        veil.style.boxShadow = 'inset 0 0 0 2.5px rgba(56,189,248,.84), inset 0 0 28px 4px rgba(59,130,246,.46), inset 0 0 98px 10px rgba(37,99,235,.24)'
        spDot.style.background = '#38bdf8'
        spDot.style.boxShadow = '0 0 0 3px rgba(56,189,248,.22), 0 0 10px #38bdf8'
        stepsPanel.style.boxShadow = '0 10px 30px rgba(0,0,0,.38), 0 0 0 1px rgba(56,189,248,.42), 0 0 22px rgba(56,189,248,.16)'
        kindTag.style.background = 'linear-gradient(135deg,#0ea5e9,#2563eb)'
        path.setAttribute('stroke', '#0284c7')
        for (var j = 0; j < cornerEls.length; j++) cornerEls[j].style.borderColor = 'rgba(56,189,248,.88)'
      }
    }

    function addAnim(el, kf, opts) {
      try {
        var a = el.animate(kf, opts)
        if (a) anims.push(a)
      } catch (e) {}
    }

    function startAnims() {
      if (anims.length || document.hidden) return
      addAnim(veil, [{ opacity: 0.76 }, { opacity: 1 }], { duration: 2800, direction: 'alternate', iterations: Infinity, easing: 'ease-in-out' })
      addAnim(topBeam, [{ transform: 'translate3d(-110%,0,0)' }, { transform: 'translate3d(260%,0,0)' }], { duration: 3600, iterations: Infinity, easing: 'linear' })
      addAnim(bottomBeam, [{ transform: 'translate3d(260%,0,0)' }, { transform: 'translate3d(-110%,0,0)' }], { duration: 3600, iterations: Infinity, easing: 'linear' })
      addAnim(leftBeam, [{ transform: 'translate3d(0,300%,0)' }, { transform: 'translate3d(0,-120%,0)' }], { duration: 4200, iterations: Infinity, easing: 'linear' })
      addAnim(rightBeam, [{ transform: 'translate3d(0,-120%,0)' }, { transform: 'translate3d(0,300%,0)' }], { duration: 4200, iterations: Infinity, easing: 'linear' })
      addAnim(sweep, [{ transform: 'translate3d(0,-45%,0)' }, { transform: 'translate3d(0,340%,0)' }], { duration: 8500, iterations: Infinity, easing: 'linear' })
      addAnim(halo, [{ opacity: 0.70 }, { opacity: 1 }], { duration: 2200, direction: 'alternate', iterations: Infinity, easing: 'ease-in-out' })
      addAnim(spDot, [{ opacity: 0.55 }, { opacity: 1 }], { duration: 1300, direction: 'alternate', iterations: Infinity, easing: 'ease-in-out' })
    }

    function stopAnims() {
      for (var i = 0; i < anims.length; i++) {
        try { anims[i].cancel() } catch (e) {}
      }
      anims.length = 0
    }

    function exitTakeover() {
      engaged = false
      clearTimeout(tIdle)
      clearTimeout(tHL)
      stopAnims()
      atmWrap.style.opacity = '0'
      wrap.style.opacity = '0'
      tip.style.opacity = '0'
      halo.style.opacity = '0'
      hl.style.opacity = '0'
      stepsPanel.style.opacity = '0'
      stepsPanel.style.transform = 'translate3d(0,8px,0)'
      localHistory.length = 0
      lastCurrentSig = ''
    }

    function onVisibilityChange() {
      if (document.hidden) {
        stopAnims()
        return
      }
      if (!engaged) return
      atmWrap.style.opacity = '1'
      wrap.style.opacity = '1'
      tip.style.opacity = '1'
      halo.style.opacity = '0.92'
      stepsPanel.style.opacity = '1'
      stepsPanel.style.transform = 'translate3d(0,0,0)'
      startAnims()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    function makeStepRow(mode, badgeText, mainText, opacity) {
      var rowEl = document.createElement('div')
      var bg = mode === 'current'
        ? (isPaused ? 'background:rgba(245,158,11,.20);box-shadow:inset 2px 0 0 #fbbf24;' : 'background:rgba(56,189,248,.20);box-shadow:inset 2px 0 0 #38bdf8;')
        : ''
      rowEl.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;padding:3px 6px;border-radius:6px;opacity:' + opacity + ';' + bg
      var icon = document.createElement('span')
      icon.textContent = mode === 'done' ? '✓' : (mode === 'current' ? '▸' : '○')
      icon.style.cssText = 'flex:0 0 auto;width:11px;text-align:center;font-size:10px;font-weight:700;color:'
        + (mode === 'done' ? '#34d399' : (mode === 'current' ? (isPaused ? '#fcd34d' : '#7dd3fc') : 'rgba(148,163,184,.7)')) + ';'
      rowEl.appendChild(icon)
      if (badgeText) {
        var bEl = document.createElement('span')
        bEl.textContent = badgeText
        bEl.style.cssText = 'flex:0 0 auto;padding:0 5px;border-radius:4px;font-size:10px;font-weight:600;'
          + (mode === 'current'
            ? (isPaused ? 'background:rgba(245,158,11,.35);color:#fef3c7;' : 'background:rgba(14,165,233,.36);color:#e0f2fe;')
            : 'background:rgba(255,255,255,.08);color:rgba(203,213,225,.85);')
        rowEl.appendChild(bEl)
      }
      var textEl = document.createElement('span')
      textEl.textContent = mainText
      textEl.style.cssText = 'flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;'
        + 'font-weight:' + (mode === 'current' ? '600' : '400') + ';'
        + 'color:' + (mode === 'current' ? '#f8fafc' : (mode === 'done' ? 'rgba(203,213,225,.76)' : 'rgba(226,232,240,.88)')) + ';'
      rowEl.appendChild(textEl)
      return rowEl
    }

    function renderStepsPanel(dd, kindLabel, currentMain, x, y) {
      var rawActor = String(dd.actor || '').trim()
      var showActor = rawActor && rawActor !== 'agent' && !/^conn-\d+$/.test(rawActor)
      var actorPrefix = showActor ? (rawActor.slice(0, 16) + ' · ') : ''
      spTitle.textContent = isPaused ? (actorPrefix + 'Agent 已暂停') : (actorPrefix + 'Agent 接管中')
      spCoord.textContent = '⌖ ' + x + ', ' + y

      if (dd.stepIndex != null && dd.stepTotal != null && dd.stepTotal > 0) {
        spCount.textContent = dd.stepIndex + ' / ' + dd.stepTotal
        spCount.style.display = 'inline-block'
      } else if (dd.seq != null && dd.seq > 0) {
        spCount.textContent = '第 ' + dd.seq + ' 步'
        spCount.style.display = 'inline-block'
      } else {
        spCount.style.display = 'none'
      }

      // 优先采用主进程传入的历史轨迹（跨页面导航仍连续）；否则使用页内累计历史
      var doneList = []
      if (Array.isArray(dd.history) && dd.history.length) {
        var hStart = Math.max(0, dd.history.length - 2)
        for (var hi = hStart; hi < dd.history.length; hi++) {
          var item = dd.history[hi]
          if (item && item.text) doneList.push(item)
        }
      } else if (localHistory.length) {
        var lStart = Math.max(0, localHistory.length - 2)
        for (var li = lStart; li < localHistory.length; li++) doneList.push(localHistory[li])
      }

      spList.textContent = ''
      for (var di = 0; di < doneList.length; di++) {
        var dItem = doneList[di]
        spList.appendChild(makeStepRow('done', dItem.kind || '', dItem.text || '', di === doneList.length - 1 ? 0.72 : 0.54))
      }

      spList.appendChild(makeStepRow('current', kindLabel, currentMain || '处理中…', 1))

      var nextList = Array.isArray(dd.next) ? dd.next : []
      var nextOp = [0.84, 0.66, 0.50]
      var maxNext = Math.min(nextList.length, 3)
      for (var ni = 0; ni < maxNext; ni++) {
        var nText = String(nextList[ni] == null ? '' : nextList[ni]).trim()
        if (!nText) continue
        spList.appendChild(makeStepRow('next', '', nText, nextOp[ni] || 0.5))
      }

      stepsPanel.style.opacity = '1'
      stepsPanel.style.transform = 'translate3d(0,0,0)'
    }

    S = window.__fxkCursor = function (dd) {
      if (!dd) return 'no-data'
      if (dd.exit) {
        exitTakeover()
        return 'exited'
      }
      if (dd.paused != null) applyPalette(dd.paused)

      // 若只给 ref 则在页面内自己量元素矩形
      if (!dd.box && dd.ref) {
        try {
          var rel = document.querySelector('[data-fxk-ref="' + dd.ref + '"]')
          if (!rel && looksSel(dd.ref)) rel = document.querySelector(dd.ref)
          if (rel) {
            var rr = rel.getBoundingClientRect()
            if (rr.width > 0 && rr.height > 0) {
              dd.box = { x: rr.left, y: rr.top, w: rr.width, h: rr.height }
              dd.x = rr.left + rr.width / 2
              dd.y = rr.top + rr.height / 2
            }
          }
        } catch (e) {}
      }

      var vw = window.innerWidth || document.documentElement.clientWidth || 1280
      var vh = window.innerHeight || document.documentElement.clientHeight || 800
      if (dd.x == null || dd.y == null) {
        if (lastX != null && lastY != null) {
          dd.x = lastX + 4
          dd.y = lastY + 3
        } else {
          // 首次无坐标步骤（如打开/读取/按键/等待）：停泊在视口中上方安全点，确保整页光效+指针+步骤立刻展示
          dd.x = Math.round(vw * 0.5)
          dd.y = Math.round(Math.min(220, vh * 0.28))
        }
      }

      var idleMs = Number(dd.idleMs) > 0 ? Number(dd.idleMs) : DEFAULT_IDLE_MS
      engaged = true
      atmWrap.style.opacity = '1'
      startAnims()
      clearTimeout(tIdle)
      tIdle = setTimeout(exitTakeover, idleMs)

      var x = Math.max(4, Math.min(vw - 4, Math.round(dd.x)))
      var y = Math.max(4, Math.min(vh - 4, Math.round(dd.y)))
      var tx = x - 4, ty = y - 3
      var far = lastX == null || Math.abs(tx - lastX) > 680 || Math.abs(ty - lastY) > 680
      var tr = 'transform 220ms cubic-bezier(.22,.61,.36,1),opacity 200ms ease'
      if (far) {
        wrap.style.transition = 'none'
        wrap.style.transform = 'translate3d(' + tx + 'px,' + ty + 'px,0)'
        void wrap.offsetWidth
        wrap.style.transition = tr
      } else {
        wrap.style.transition = tr
        wrap.style.transform = 'translate3d(' + tx + 'px,' + ty + 'px,0)'
      }
      lastX = tx
      lastY = ty
      wrap.style.opacity = '1'
      halo.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)'
      halo.style.opacity = '0.92'

      var kindLabel = KIND[dd.kind] || KIND.click
      var h = humanize(dd)
      var currentMain = [h.title, h.value].filter(Boolean).join(' · ')

      // 将上一条活动步骤记入本地历史（未传入主进程 history 时兜底）
      var curSig = (dd.seq || '') + '|' + kindLabel + '|' + currentMain
      if (!Array.isArray(dd.history) && lastCurrentSig && lastCurrentSig !== curSig) {
        var parts = lastCurrentSig.split('|')
        localHistory.push({ kind: parts[1] || '', text: parts.slice(2).join('|') || '完成' })
        if (localHistory.length > 6) localHistory.shift()
      }
      lastCurrentSig = curSig

      if (dd.seq != null && dd.seq > 0) {
        seqDot.textContent = String(dd.seq)
        seqDot.style.display = 'flex'
      } else {
        seqDot.style.display = 'none'
      }
      kindTag.textContent = kindLabel
      goalText.textContent = h.title || ''
      goalText.style.display = h.title ? 'block' : 'none'
      valText.textContent = h.value || ''
      valText.style.display = h.value ? 'block' : 'none'
      sep.style.display = (h.title && h.value) ? 'inline' : 'none'
      coordPill.textContent = x + ', ' + y
      tip.style.opacity = '1'

      // 指针胶囊贴边翻转 + 避开右下角步骤浮卡
      try {
        var tw = tip.offsetWidth || 190
        var th = tip.offsetHeight || 28
        var nearPanel = x > vw - 370 && y > vh - 210
        var flipX = nearPanel || (vw > 0 && tx + 22 + tw > vw - 10)
        var flipY = nearPanel || (vh > 0 && ty + 22 + th > vh - 10)
        tip.style.left = flipX ? 'auto' : '22px'
        tip.style.right = flipX ? '22px' : 'auto'
        tip.style.top = flipY ? 'auto' : '22px'
        tip.style.bottom = flipY ? '22px' : 'auto'
      } catch (e) {}

      // 更新右下角「操作步骤」浮卡
      renderStepsPanel(dd, kindLabel, currentMain, x, y)

      // 目标元素高亮框
      if (dd.box && dd.box.w > 0 && dd.box.h > 0) {
        hl.style.transition = 'none'
        hl.style.transform = 'translate3d(' + Math.round(dd.box.x) + 'px,' + Math.round(dd.box.y) + 'px,0)'
        hl.style.width = Math.round(dd.box.w) + 'px'
        hl.style.height = Math.round(dd.box.h) + 'px'
        if (h.title) {
          hlTag.textContent = h.title
          hlTag.style.display = 'block'
        } else {
          hlTag.style.display = 'none'
        }
        try {
          hl.animate([{ opacity: 0 }, { opacity: 0.96 }], { duration: 120, easing: 'ease-out', fill: 'forwards' })
        } catch (e) { hl.style.opacity = '0.96' }
        clearTimeout(tHL)
        tHL = setTimeout(function () {
          try {
            hl.animate([{ opacity: 0.96 }, { opacity: 0 }], { duration: 450, easing: 'ease-in', fill: 'forwards' })
          } catch (e) { hl.style.opacity = '0' }
        }, 1800)
      }

      // 点击 / 输入 / 按键双层扩散涟漪
      if (dd.kind === 'click' || dd.kind === 'press' || dd.kind === 'fill') {
        try {
          ring.animate(
            [{ transform: 'scale(.25)', opacity: 0.96 }, { opacity: 0.55, offset: 0.65 }, { transform: 'scale(2.3)', opacity: 0 }],
            { duration: 680, easing: 'cubic-bezier(.2,.6,.3,1)', fill: 'forwards' }
          )
          ring2.animate(
            [{ transform: 'scale(.2)', opacity: 0.78 }, { transform: 'scale(3.1)', opacity: 0 }],
            { duration: 820, delay: 110, easing: 'cubic-bezier(.2,.6,.3,1)', fill: 'forwards' }
          )
        } catch (e) {}
      }
      return 'ok'
    }
    S.__v = VER
  }
  return S(d)
})
