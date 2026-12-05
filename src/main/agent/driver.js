import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { webContents } from 'electron'
import { ElementMemory } from './memory.js'
import { annotate } from './annotate.js'
import { currentActor } from './actor.js'
import { isGoogleAuthCdpBypassUrl } from '../region-profile.js'
import { captureAxSnapshot, formatAxSnapshot, resolveAxNodeBox, extractPageText } from './ax-snapshot.js'
import { attachDiagnostics, getDiagnostics, setDialogPolicy } from './diagnostics.js'
import { runBatch } from './batch.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const read = (f) => fs.readFileSync(path.join(__dirname, 'inject', f), 'utf8')
const SNAP = read('snapshot.js')
const LOCATE = read('locate.js')
/** 判断 ref 看起来像 CSS 选择器（#id / .cls / [attr] / tag#id 等），此时先按选择器查，查不到再回退语义文本 */
const looksLikeSelector = (v) => /^[#.[]/.test(v) || /^[a-z][\w-]*[#.[]/i.test(v)
const FOCUS = read('focus.js')
const SETVALUE = read('setvalue.js')
const SEMANTIC = read('semantic.js')
const REGION = read('region.js')
const FINDTEXT = read('findtext.js')
const PRESS = read('press.js')
const CURSOR = read('cursor.js')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** Agent 主动 attach 的 debugger 闲置这么久后自动释放，避免长期占着 CDP 影响页面。 */
const CDP_IDLE_DETACH_MS = 90_000
function withTimeout(promise, ms, label) {
  let timer
  const t = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`timeout(${ms}ms): ${label}`)), ms) })
  return Promise.race([promise, t]).finally(() => clearTimeout(timer))
}

function normClip(v) {
  let x, y, w, h
  if (Array.isArray(v)) [x, y, w, h] = v
  else if (v && typeof v === 'object') ({ x, y, w, h } = v)
  else if (typeof v === 'string') [x, y, w, h] = v.split(',').map(Number)
  else throw new Error('bad clip: ' + JSON.stringify(v))
  const n = [x, y, w, h].map((k) => Number(k))
  if (n.some((k) => !Number.isFinite(k))) throw new Error('bad clip: ' + JSON.stringify(v))
  return { x: n[0], y: n[1], w: Math.abs(n[2]) || 1, h: Math.abs(n[3]) || 1 }
}

function clampArea(a, reg) {
  const maxW = 8000
  const maxH = 20000
  let x = Math.max(0, Math.round(a.x))
  let y = Math.max(0, Math.round(a.y))
  let w = Math.max(1, Math.round(a.w))
  let h = Math.max(1, Math.round(a.h))
  w = Math.min(w, maxW, Math.max(1, reg.docW - x))
  h = Math.min(h, maxH, Math.max(1, reg.docH - y))
  return { x, y, w, h }
}

export class Driver {
  constructor(manager) {
    this.manager = manager
    this.locks = new Map()
    this.memory = new ElementMemory(path.join(manager.memoryDir, 'element-memory.json'))
    this.recent = []
    // Agent 自己的「当前页签」——与用户界面的 activeTabId 解耦，
    // 这样 Agent 可以静默操作后台页签，不把用户正在看的页面切走。
    this.agentTab = new Map()
  }

  /**
   * 决定这次操作打在哪个页签上：
   * 显式 tabId > Agent 记下的页签（setAgentTab）> 容器当前激活页签。
   * 全程不改 activeTabId，所以不会把用户正在看的页面切走。
   */
  pickTabId(id, tabId) {
    if (tabId) return tabId
    const c = this.manager.get(id)
    if (!c) return tabId
    const remembered = this.agentTab.get(id)
    if (remembered && c.tabs.has(remembered)) return remembered
    return c.activeTabId
  }

  /** 让后续省略 tab 的调用都打到这个页签（不切界面）。 */
  setAgentTab(id, tabId) {
    if (!id) return null
    if (!tabId) { this.agentTab.delete(id); return null }
    this.agentTab.set(id, tabId)
    return tabId
  }

  resolve(id, tabId) {
    const c = this.manager.get(id)
    if (!c) throw new Error(`container not found: ${id}`)
    tabId = this.pickTabId(id, tabId)
    const t = tabId ? c.tabs.get(tabId) : c.tabs.get(c.activeTabId)
    if (!t) throw new Error(`tab not found: ${tabId || 'active'}`)
    const wcId = this.manager.webContentsIdOf(t.id)
    if (!wcId) throw new Error(`网页还没准备好（webview 未注册）: ${t.id}`)
    const wc = webContents.fromId(wcId)
    if (!wc || wc.isDestroyed()) throw new Error(`webContents 不可用: ${t.id}`)
    this.manager.power?.wake(t.id)
    // 点亮容器栏「Agent 接管中」标记（静默操作也照样点亮，用户能看见谁在被操作）
    try { this.manager.markAgentActive?.(c.id, t.id, this._op || 'operate', currentActor()) } catch {}
    this._op = null
    return { c, t, wc }
  }

  /** 解析 + 确保该页签的 webview 已存在（懒加载/回收后按需唤醒） */
  async resolveReady(id, tabId) {
    const c = this.manager.get(id)
    if (!c) throw new Error(`container not found: ${id}`)
    tabId = this.pickTabId(id, tabId)
    const t = tabId ? c.tabs.get(tabId) : c.tabs.get(c.activeTabId)
    if (!t) throw new Error(`tab not found: ${tabId || 'active'}`)
    const ok = await this.manager.ensureTabReady(t.id)
    if (!ok) throw new Error(`网页无法唤醒（webview 创建超时）: ${t.id}`)
    return this.resolve(id, t.id)
  }

  async cdp(wc, method, params = {}) {
    let pageUrl = ''
    try { pageUrl = wc.getURL() || '' } catch {}
    // Google 登录页的 BotGuard 会检测挂载中的 debugger，attach 后必被拦成 rrk=46。
    if (isGoogleAuthCdpBypassUrl(pageUrl) && !wc.debugger.isAttached()) {
      throw new Error('Google 登录页禁止附着 CDP debugger（防 rrk=46）')
    }
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3')
      wc.__fxkAgentAttachedDebugger = true
      try { await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }) } catch {}
      // attach 成功后顺手挂上页签观测：弹窗自动应答、4xx/5xx 与 console 报错自动留存。
      // 地区覆写（用户/插件自己占着 debugger）时不抢监听，避免干扰既有 CDP 会话。
      if (!wc.__fxkRegionId && typeof attachDiagnostics === 'function') {
        try { attachDiagnostics(wc) } catch {}
        try { Promise.resolve(wc.debugger.sendCommand('Page.enable')).catch(() => {}) } catch {}
        try { Promise.resolve(wc.debugger.sendCommand('Network.enable')).catch(() => {}) } catch {}
      }
    }
    if (wc.__fxkAgentAttachedDebugger) this._armCdpIdleDetach(wc)
    return wc.debugger.sendCommand(method, params)
  }

  /** 每次 Agent CDP 调用续期；闲置到期且无地区覆写/DevTools 占用时安全 detach。 */
  _armCdpIdleDetach(wc) {
    try { clearTimeout(wc.__fxkCdpIdleTimer) } catch {}
    wc.__fxkCdpIdleTimer = setTimeout(() => {
      wc.__fxkCdpIdleTimer = null
      try {
        if (wc.isDestroyed?.()) return
        if (wc.__fxkRegionId || wc.isDevToolsOpened?.() || !wc.__fxkAgentAttachedDebugger) return
        if (wc.debugger?.isAttached?.()) wc.debugger.detach()
      } catch {}
      wc.__fxkAgentAttachedDebugger = false
    }, CDP_IDLE_DETACH_MS)
    try { wc.__fxkCdpIdleTimer.unref?.() } catch {}
  }

  async withLock(id, fn) {
    const prev = this.locks.get(id) || Promise.resolve()
    let release
    const cur = new Promise((r) => (release = r))
    this.locks.set(id, prev.then(() => cur))
    await prev
    try { return await fn() } finally {
      release()
      if (this.locks.get(id) === cur) this.locks.delete(id)
    }
  }

  async js(id, tabId, code, timeout = 15000) {
    const { wc } = await this.resolveReady(id, tabId)
    return withTimeout(wc.executeJavaScript(code, true), timeout, 'executeJavaScript')
  }

  /** 在已解析的 wc 上直接执行，省掉一次 resolveReady 往返（截图内部逐条注入用） */
  async jsIn(wc, code, timeout = 12000) {
    return withTimeout(wc.executeJavaScript(code, true), timeout, 'executeJavaScript')
  }

  record(op, target, value) {
    this.recent.push({ op, target, value, page: this.recentPage || '', at: Date.now() })
    if (this.recent.length > 60) this.recent.shift()
  }

  recentOps(n = 20) { return this.recent.slice(-n) }

  /** 在页面上呈现 Ego 风格整页接管光效、AI 光标与操作步骤浮卡。
   *  rect 用页面视口坐标（CSS 像素），不要乘 zoom —— CDP 才需要物理像素。
   *  纯视觉提示：任何失败都吞掉，绝不影响操作本身。 */
  async _cursor(id, tabId, rect, label, kind = 'click', ref = null, hud = null) {
    let pageUrl = ''
    let resolvedTabId = tabId || null
    let wc = null
    try {
      const c = this.manager.get?.(id)
      resolvedTabId = tabId || c?.activeTabId || null
      const wcId = this.manager.webContentsIdOf?.(resolvedTabId)
      wc = wcId != null && typeof webContents !== 'undefined' ? webContents.fromId(wcId) : null
      if (wc && !wc.isDestroyed?.()) pageUrl = wc.getURL?.() || ''
      if (!pageUrl && resolvedTabId) pageUrl = c?.tabs?.get?.(resolvedTabId)?.url || ''
    } catch {}
    if (isGoogleAuthCdpBypassUrl(pageUrl)) return
    try {
      if (this.manager.readSettings?.().agentPageCursor === false) return
    } catch {}

    const TTL = 90000
    const actor = currentActor()
    const now = Date.now()
    this._seq = this._seq || new Map()
    const sk = id + ':' + (resolvedTabId || '')
    const prev = this._seq.get(sk)
    const seq = prev && now - prev.at < TTL ? prev.n + 1 : 1
    this._seq.set(sk, { n: seq, at: now })

    const KIND_CN = {
      click: '点击', press: '按键', fill: '输入', select: '选择',
      scroll: '滚动', hover: '悬停', upload: '上传', open: '打开',
      read: '读取', wait: '等待', shot: '截图', back: '后退',
      forward: '前进', reload: '刷新', eval: '执行', sleep: '停留',
    }
    this._tabSteps = this._tabSteps || new Map()
    let trail = this._tabSteps.get(sk)
    if (!trail || now - trail.at >= TTL) {
      trail = { at: now, history: [], lastStep: null, lastPayload: null }
      this._tabSteps.set(sk, trail)
    }
    const titleStr = hud && typeof hud === 'object' && hud.title ? String(hud.title).slice(0, 28) : ''
    const valueStr = hud && typeof hud === 'object' && hud.value != null && hud.value !== '' ? String(hud.value).slice(0, 34) : ''
    const labelStr = String(label || '').slice(0, 36)
    const stepText = [titleStr || labelStr || '页面操作', valueStr].filter(Boolean).join(' · ').slice(0, 46)
    const curStep = { kind: KIND_CN[kind] || '操作', text: stepText }
    if (trail.lastStep && (trail.lastStep.kind !== curStep.kind || trail.lastStep.text !== curStep.text)) {
      trail.history.push(trail.lastStep)
      if (trail.history.length > 6) trail.history.shift()
    }
    trail.lastStep = curStep
    trail.at = now

    const payload = {
      label: labelStr,
      kind,
      seq,
      actor,
      paused: !!this.manager.agentPaused,
      idleMs: TTL,
      history: trail.history.slice(-3),
    }
    if (hud && typeof hud === 'object') {
      if (titleStr) payload.title = titleStr
      if (valueStr) payload.value = valueStr
      if (Array.isArray(hud.next) && hud.next.length) payload.next = hud.next.slice(0, 5).map((s) => String(s).slice(0, 44))
      if (hud.stepIndex != null) payload.stepIndex = Number(hud.stepIndex)
      if (hud.stepTotal != null) payload.stepTotal = Number(hud.stepTotal)
    }
    if (rect && rect.w > 0 && rect.h > 0) {
      payload.x = Math.round(rect.x + rect.w / 2)
      payload.y = Math.round(rect.y + rect.h / 2)
      payload.box = { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h) }
    }
    if (ref) payload.ref = ref
    trail.lastPayload = { ...payload, box: undefined }

    // 导航到新页面后若仍处于接管期，自动重注整页光效与步骤面板，避免跳转断档
    if (wc && typeof wc.on === 'function' && !wc.__fxkCursorNavBound) {
      wc.__fxkCursorNavBound = true
      const reapply = () => {
        try {
          if (wc.isDestroyed?.()) return
          const curUrl = wc.getURL?.() || ''
          if (isGoogleAuthCdpBypassUrl(curUrl)) return
          if (this.manager.readSettings?.().agentPageCursor === false) return
          const activeTabs = this.manager.agentActivityState?.().tabs || {}
          if (!resolvedTabId || !activeTabs[resolvedTabId]) return
          const latest = this._tabSteps?.get(sk)
          if (!latest?.lastPayload) return
          const replay = { ...latest.lastPayload, paused: !!this.manager.agentPaused }
          wc.executeJavaScript(`(${CURSOR})(${JSON.stringify(replay)})`, true).catch(() => {})
        } catch {}
      }
      wc.on('did-finish-load', reapply)
    }

    try { await this.js(id, tabId, (`(${CURSOR})(${JSON.stringify(payload)})`), 2500) } catch { /* 视觉提示失败不打断操作 */ }
  }

  /** 接管到期或手动熄灭时，同步淡出页内整页光效与步骤浮卡。 */
  async clearOverlay(containerId, tabId = null, actor = 'agent') {
    try {
      const c = this.manager.get?.(containerId)
      if (!c) return
      const tabIds = tabId ? [tabId] : [...(c.tabs?.keys?.() || [])]
      for (const tid of tabIds) {
        this._tabSteps?.delete(`${containerId}:${tid}`)
        this._seq?.delete(`${containerId}:${tid}`)
        const wcId = this.manager.webContentsIdOf?.(tid)
        if (wcId == null) continue
        const wc = webContents.fromId(wcId)
        if (!wc || wc.isDestroyed?.()) continue
        const url = wc.getURL?.() || ''
        if (isGoogleAuthCdpBypassUrl(url)) continue
        wc.executeJavaScript(`(${CURSOR})(${JSON.stringify({ exit: true, actor })})`, true).catch(() => {})
      }
    } catch {}
  }

  /** 用户切换 F6 暂停/恢复时，同步所有当前接管页签的光效配色（蓝青 ↔ 琥珀金）。 */
  async syncOverlayPause(paused) {
    try {
      const state = this.manager.agentActivityState?.() || { tabs: {} }
      for (const [tid, info] of Object.entries(state.tabs || {})) {
        const wcId = this.manager.webContentsIdOf?.(tid)
        if (wcId == null) continue
        const wc = webContents.fromId(wcId)
        if (!wc || wc.isDestroyed?.()) continue
        const url = wc.getURL?.() || ''
        if (isGoogleAuthCdpBypassUrl(url)) continue
        const sk = `${info.containerId}:${tid}`
        const latest = this._tabSteps?.get(sk)?.lastPayload
        const payload = latest
          ? { ...latest, paused: !!paused }
          : { kind: 'open', label: info.op || 'Agent 接管中', actor: info.actor || 'agent', paused: !!paused }
        wc.executeJavaScript(`(${CURSOR})(${JSON.stringify(payload)})`, true).catch(() => {})
      }
    } catch {}
  }

  async pressAt(wc, rect, label) {
    // CDP Input.dispatchMouseEvent 的坐标就是页面 CSS 像素（实测 zoom=1.8 时 x=300 仍收到 clientX=300）。
    // 早期版本在这里乘了 wc.getZoomFactor()，导致 zoom≠1 的页签（正式容器）所有真实点击整体偏移、全部点空，
    // 而 selfHit 自检是按 rect 算的所以照样报 true —— 这是「点新建没反应、下拉点不开、候选点不中」的根因。
    const x = Math.round(rect.x + rect.w / 2)
    const y = Math.round(rect.y + rect.h / 2)
    await this.cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
    await sleep(20)
    await this.cdp(wc, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await sleep(30)
    await this.cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
    await sleep(150)
    return { ok: true, target: label, at: { x, y }, text: rect.text }
  }

  /** 点击前的 DOM 变更计数器 + 页面指纹（后者用于判定这次点击到底发生了什么） */
  async _mutStart(id, tabId) {
    await this.js(id, tabId,
      '(function(){window.__fxkBb=(function(){var v=function(e){return e&&e.offsetParent!==null};try{return {'
      + 'hash:String(location.hash||"").slice(-60),'
      + 'dlg:[].filter.call(document.querySelectorAll(".crm-c-dialog,[class*=modal]"),v).length,'
      + 'steplist:!!document.querySelector(".crm-comp-steplist"),'
      + 'form:document.querySelectorAll(".f-g-item").length,'
      + 'panel:[].filter.call(document.querySelectorAll(".crm-w-panel,.crm-w-checkbox,[class*=dropdown-panel]"),v).length'
      + '}}catch(e){return null}})();'
      + 'window.__fxkMut=0;try{window.__fxkMo&&window.__fxkMo.disconnect()}catch(e){}'
      + 'try{window.__fxkMo=new MutationObserver(function(rs){window.__fxkMut+=rs.length});'
      + 'window.__fxkMo.observe(document.documentElement,{childList:true,subtree:true,attributes:true})}catch(e){}return 1})()',
      5000).catch(() => null)
    return null
  }

  async _mutEnd(id, tabId, waitMs = 400) {
    await sleep(waitMs)
    const n = await this.js(id, tabId,
      '(function(){var n=window.__fxkMut||0;try{window.__fxkMo&&window.__fxkMo.disconnect()}catch(e){}return n})()',
      5000).catch(() => null)
    return typeof n === 'number' ? n : null
  }

  /**
   * 点击后定性：把「DOM 变了多少次」升级成「页面到底发生了什么」。
   * 用点击前后两份页面指纹做差（不是看单次快照——页面里常驻着陈旧的弹层，单次快照会把旧弹层算成新弹的）。
   * verdict: navigated / biz_type_picker / dialog_opened / form_opened / panel_opened / changed_some / no_change
   */
  async _diagnose(id, tabId, changed, { crm = true } = {}) {
    const FP = '(function(){var v=function(e){return e&&e.offsetParent!==null};try{return {'
      + 'hash:String(location.hash||"").slice(-60),'
      + 'dlg:[].filter.call(document.querySelectorAll(".crm-c-dialog,[class*=modal]"),v).length,'
      + 'steplist:!!document.querySelector(".crm-comp-steplist"),'
      + 'steplistText:(function(){var d=document.querySelector(".crm-comp-steplist");return d?String(d.innerText||"").slice(0,40):""})(),'
      + 'form:document.querySelectorAll(".f-g-item").length,'
      + 'panel:[].filter.call(document.querySelectorAll(".crm-w-panel,.crm-w-checkbox,[class*=dropdown-panel]"),v).length'
      + '}}catch(e){return null}})()'
    const sample = () => this.js(id, tabId, FP, 6000).catch(() => null)
    let after = await sample()
    if (!after) return null
    // 表单是异步挂载的：点「确定」后弹层立刻消失、.f-g-item 往往晚 100~400ms 才出现。
    // 只在「当前没有表单行且本次点击确实有变更」时补采一次，避免把 form_opened 误判成 changed_some。
    // 通用站点没有 .f-g-item 语义，轮询只会白等 1.2s；CRM 才需要这段观察窗口。
    if (crm && (after.form || 0) === 0 && Number(changed) > 0) {
      for (let i = 0; i < 3; i++) {
        await sleep(400)
        const again = await sample()
        if (!again) break
        after = again
        if ((again.form || 0) > 0) break
      }
    }
    const bb = await this.js(id, tabId, '(function(){return window.__fxkBb||null})()', 4000).catch(() => null)
    const b = (bb && typeof bb === 'object') ? bb : { hash: after.hash, dlg: 0, form: 0, panel: 0, steplist: false }
    const delta = {
      dialogs: (after.dlg || 0) - (b.dlg || 0),
      formRows: (after.form || 0) - (b.form || 0),
      panels: (after.panel || 0) - (b.panel || 0),
      navigated: after.hash !== b.hash,
    }
    let verdict = 'no_change'
    let hint = '页面结构没变化：多半点空了或控件没绑事件，换目标元素再试（下拉改点 .select-icon）'
    if (delta.navigated) {
      verdict = 'navigated'
      hint = '路由已跳转，内容可能还在异步加载，稍等再快照一次'
    } else if (delta.dialogs > 0) {
      verdict = after.steplist ? 'biz_type_picker' : 'dialog_opened'
      hint = after.steplist
        ? '弹出的是业务类型分流层（不是故障）：选类型后点弹层里的「确定」才进表单'
        : '弹出了新的对话框/弹层，先读它的文案再决定点哪个按钮'
    } else if (delta.formRows > 0) {
      verdict = 'form_opened'
      hint = '表单已打开，可以开始填字段'
    } else if (delta.panels > 0) {
      verdict = 'panel_opened'
      hint = '下拉面板已展开，接着点面板里的 li 选项'
    } else if (delta.dialogs < 0) {
      verdict = 'dialog_closed'
      hint = '弹层被关掉了但表单没出现：可能是校验拦截（看 toast）、业务类型没选、或权限不足'
    } else if (Number(changed) > 0) {
      verdict = 'changed_some'
      hint = '页面有变更但没出现弹层/表单/面板，检查是否有 toast 报错或只是 hover 样式'
    }
    return { verdict, hint, delta, dialogText: after.steplistText || null }
  }

  /**
   * 智能点击：先诊断「坐标点到底命中谁」，可达走 CDP 真实点击，不可达（被遮罩/浮层盖住、
   * 元素不在视口内）则改为在 DOM 层派发完整指针事件序列，绕过命中测试直接命中目标元素。
   *
   * 这是对纷享销客「点了没反应」的通用兜底：弹层留下的 .ui-mask / .el-dialog__wrapper
   * 会盖住底层控件，CDP 点击打到遮罩上，DOM 派发则不受影响。
   *
   * opts.force: 'auto'(默认) | 'cdp' | 'dom' | 'jquery' | 'react' | 'parent-dom' | 'keyboard'
   * opts.verify: 默认 true，点击后统计 DOM 变更数，返回 changed 供调用方判断是否生效
   */
  async smartPress(id, tabId, spec, label, opts = {}) {
    const { wc } = await this.resolveReady(id, tabId)
    // 纷享 CRM 的表单是异步挂载的，诊断要留观察窗口；通用站点不必为 CRM 轮询白等。
    const crm = opts.diagnose === 'crm' || /fxiaoke\.com/i.test(wc.getURL())
    const force = opts.force || 'auto'
    const verify = opts.verify !== false
    const info = await this.js(id, tabId, `(${PRESS})(${JSON.stringify(spec)}, 'probe')`, 8000).catch(() => null)
    const probed = info && info.ok ? info : null
    const rect = probed?.rect || opts.rect || null

    const canCdp = probed ? (probed.selfHit && probed.inView !== false) : !!rect
    const useCdp = force === 'cdp' || (force === 'auto' && canCdp)

    if (useCdp) {
      if (!rect) throw new Error('点击目标不可用（既没探到矩形，也没传 rect）')
      if (verify) await this._mutStart(id, tabId)
      await this._cursor(id, tabId, rect, label, 'click', null, opts.hud)
      const r = await this.pressAt(wc, { x: rect.x, y: rect.y, w: rect.w, h: rect.h, text: label }, label)
      const changed = verify ? await this._mutEnd(id, tabId, crm ? 380 : 120) : null
      return {
        ...r, via: 'cdp', matchedBy: opts.matchedBy || null,
        selfHit: probed?.selfHit ?? null, inView: probed?.inView ?? null, blockedBy: probed?.blockedBy ?? null,
        hit: probed?.hit ?? null, changed,
        diagnose: verify ? await this._diagnose(id, tabId, changed, { crm }) : null,
      }
    }

    // L2 兜底链：DOM 完整指针序列 → jQuery → React props → 父级 → 键盘
    const chain = force === 'auto' ? ['dom', 'jquery', 'react', 'parent-dom', 'keyboard'] : [force]
    if (verify) await this._mutStart(id, tabId)
    if (rect) await this._cursor(id, tabId, rect, label, 'click', null, opts.hud)
    let last = null
    let used = null
    for (const m of chain) {
      const res = await this.js(id, tabId, `(${PRESS})(${JSON.stringify(spec)}, ${JSON.stringify(m)})`, 8000)
        .catch((e) => ({ ok: false, reason: String((e && e.message) || e) }))
      last = res
      if (res && res.ok) { used = m; break }
    }
    const changed = verify ? await this._mutEnd(id, tabId, crm ? 450 : 120) : null
    if (!used) {
      const why = last?.reason ? `（${last.reason}）` : ''
      const blk = probed?.blockedBy ? `，目标被 ${probed.blockedBy} 遮挡` : ''
      throw new Error(`点击失败${why}${blk}`)
    }
    await sleep(120)
    return {
      ok: true, target: label,
      at: probed?.rect ? { x: probed.rect.x + Math.round(probed.rect.w / 2), y: probed.rect.y + Math.round(probed.rect.h / 2) } : null,
      text: probed?.text || label,
      via: last.via || used, fired: last.fired || null, matchedBy: opts.matchedBy || null,
      selfHit: probed?.selfHit ?? null, inView: probed?.inView ?? null,
      blockedBy: probed?.blockedBy ?? null, hit: probed?.hit ?? null, changed,
      note: probed?.blockedBy ? `坐标点击会被 ${probed.blockedBy} 拦截，已改用 DOM 派发` : null,
      diagnose: verify ? await this._diagnose(id, tabId, changed, { crm }) : null,
    }
  }

  /** 语义定位：先查记忆里的选择器，命中直接点；没命中才扫描并记住 */
  async locateByText(id, target, tabId, opts = {}) {
    const { wc } = await this.resolveReady(id, tabId)
    const pageKey = ElementMemory.pageKey(wc.getURL())
    // 指定 scope 时不读也不写跨轮记忆：记忆里存的是整页的绝对选择器，与 scope 无关。
    // 若复用，--within 命中的元素会被记住，之后不带 within 的调用反而点到弹层里去了（实测踩到）。
    const useCache = !opts.scope
    const cached = useCache ? this.memory.get(pageKey, target) : null
    const res = await this.js(id, tabId,
      `(${SEMANTIC})(${JSON.stringify(String(target))}, ${JSON.stringify(cached?.selector || null)}, ${opts.preferField ? 'true' : 'false'}, ${JSON.stringify(opts.scope || null)})`, 10000)
    if (!res || !res.ok) {
      const cands = res?.candidates?.length ? ` | 候选：${res.candidates.join(' / ')}` : ''
      throw new Error((res?.reason || 'not found') + cands)
    }
    if (useCache) {
      if (res.mode === 'scan') this.memory.put(pageKey, target, res.selector)
      else this.memory.bump(pageKey, target)
    }
    return { wc, res, pageKey }
  }

  /** 直接按 CSS 选择器定位（跳过语义文本扫描）：命中返回矩形与 selector，未命中返回 null。
   *  用途：Bing/百度等站点的搜索框是没有文本的 <textarea>/<input>，语义扫描拿不到，只能用选择器。 */
  async querySelectorRect(id, tabId, sel) {
    const code = '(function(){var list=[];try{list=document.querySelectorAll(' + JSON.stringify(sel) + ')}catch(e){return null}'
      + 'for(var i=0;i<list.length;i++){var el=list[i];var r=el.getBoundingClientRect();'
      + 'if(r.width<1||r.height<1)continue;var cs=getComputedStyle(el);'
      + 'if(cs.visibility==="hidden"||cs.display==="none"||Number(cs.opacity)===0)continue;'
      + 'try{el.scrollIntoView({block:"center",inline:"center"})}catch(e){}r=el.getBoundingClientRect();'
      + 'return {x:r.left,y:r.top,w:r.width,h:r.height,index:i,tag:el.tagName.toLowerCase(),'
      + 'text:String(el.innerText||el.value||el.getAttribute("aria-label")||"").replace(/\s+/g," ").trim().slice(0,120),'
      + 'selector:' + JSON.stringify(sel) + '}}'
      + 'return null})()'
    return await this.js(id, tabId, code, 6000).catch(() => null)
  }

  /**
   * 把 @N / eN / CSS 选择器 / 语义文字统一解析成页面视口矩形。
   * @N 走 AX 后端节点；eN 是旧 ref；选择器直接查；其余按语义文字定位。
   */
  async _targetRect(id, tabId, ref, wc) {
    const raw = String(ref || '').trim()
    if (!raw) throw new Error('缺少 ref/selector')
    if (/^@\d+$/.test(raw)) {
      wc = wc || (await this.resolveReady(id, tabId)).wc
      return await resolveAxNodeBox(this, wc, raw)
    }
    const direct = /^e\d+$/.test(raw) ? `[data-fxk-ref="${raw}"]` : (looksLikeSelector(raw) ? raw : null)
    if (direct) {
      const hit = await this.querySelectorRect(id, tabId, direct)
      if (hit) return hit
      throw new Error(`目标未找到: ${raw}`)
    }
    const { res } = await this.locateByText(id, raw, tabId)
    return { x: res.x, y: res.y, w: res.w, h: res.h, selector: res.selector }
  }

  /** 把 @N / eN / CSS 选择器 / 语义文字统一解析成可用的 CSS 选择器（@N 返回 null）。 */
  async _targetSelector(id, tabId, ref) {
    const raw = String(ref || '').trim()
    if (!raw) throw new Error('缺少 ref/selector')
    if (/^@\d+$/.test(raw)) return null
    if (/^e\d+$/.test(raw)) return `[data-fxk-ref="${raw}"]`
    if (looksLikeSelector(raw)) return raw
    const { res } = await this.locateByText(id, raw, tabId)
    return res.selector
  }

  async click(id, ref, tabId, opts = {}) {
    const isRef = /^e\d+$/.test(String(ref || ''))
    const isAxRef = /^@\d+$/.test(String(ref || ''))
    return this.withLock(id, async () => {
      if (isAxRef) {
        const { wc } = await this.resolveReady(id, tabId)
        const box = await resolveAxNodeBox(this, wc, ref)
        await this._cursor(id, tabId, box, String(ref), 'click', ref, opts.hud)
        let via = 'ax-cdp'
        let at
        try {
          const r = await this.pressAt(wc, box, ref)
          at = r.at
        } catch (e) {
          // 坐标点击被遮挡/不可用时，退到 DOM 层直接派发 click，绕过命中测试。
          via = 'ax-dom'
          at = { x: Math.round(box.x + box.w / 2), y: Math.round(box.y + box.h / 2) }
          const resolved = await this.cdp(wc, 'DOM.resolveNode', { backendNodeId: box.backendNodeId })
          const objectId = resolved?.object?.objectId || resolved?.objectId
          if (!objectId) throw e
          await this.cdp(wc, 'Runtime.callFunctionOn', {
            objectId,
            functionDeclaration: 'function(){ if (typeof this.click === "function") this.click(); return true }',
            returnByValue: true,
          })
        }
        this.record('click', ref, 'via:' + via)
        return { ok: true, ref, via, at, backendNodeId: box.backendNodeId }
      }
      if (!isRef) {
        const raw = String(ref || '').trim()
        if (looksLikeSelector(raw)) {
          const hit = await this.querySelectorRect(id, tabId, raw)
          if (hit) {
            await sleep(60)
            const r = await this.smartPress(id, tabId, { selector: raw, index: hit.index }, hit.text || raw,
              { ...opts, rect: hit, matchedBy: 'selector' })
            this.record('click', hit.text || raw, 'via:' + r.via)
            const w = []
            if (r.blockedBy) w.push('点击位置被「' + r.blockedBy + '」遮挡')
            return { ...r, matchedBy: 'selector', selector: raw, ...(w.length ? { warn: w.join('；') } : {}) }
          }
        }
        const { res } = await this.locateByText(id, ref, tabId, { scope: opts.within })
        await sleep(60)
        const r = await this.smartPress(id, tabId, { selector: res.selector }, res.text || String(ref),
          { ...opts, rect: { x: res.x, y: res.y, w: res.w, h: res.h }, matchedBy: res.mode })
        this.record('click', res.text || String(ref), 'via:' + r.via)
        // 语义扫描是全页文字匹配，容易点到同名控件（实测"其他"命中了筛选栏「全部业务类型」）。
        // 命中文字与目标文字互不包含时明确报警，别让调用方把"有 DOM 变化"当成点对了。
        const w = []
        const want = String(ref).replace(/\s+/g, ' ').trim()
        const got = String(res.text || '').replace(/\s+/g, ' ').trim()
        if (got && want && got.indexOf(want) < 0 && want.indexOf(got) < 0) {
          w.push('目标「' + want + '」实际命中「' + got + '」' + (opts.within ? '' : '（建议加 --within 限定范围）'))
        }
        if (r.blockedBy) w.push('点击位置被「' + r.blockedBy + '」遮挡')
        return { ...r, matchedBy: res.mode, selector: res.selector, ...(w.length ? { warn: w.join('；') } : {}) }
      }
      await this.resolveReady(id, tabId)
      const r1 = await this.js(id, tabId, `(${LOCATE})(${JSON.stringify(ref)})`, 8000)
      if (!r1) throw new Error(`ref not found: ${ref}（请重新 snapshot）`)
      await sleep(80)
      const r2 = await this.js(id, tabId, `(${LOCATE})(${JSON.stringify(ref)})`, 8000)
      if (!r2) throw new Error(`ref lost: ${ref}`)
      const r = await this.smartPress(id, tabId, { ref: String(ref) }, r2.text || ref,
        { ...opts, rect: { x: r2.x, y: r2.y, w: r2.w, h: r2.h }, matchedBy: 'ref' })
      this.record('click', r2.text || ref, 'via:' + r.via)
      return { ...r, ref }
    })
  }

  /** 值是否真的写进去了（忽略空白差异） */
  _valueMatches(a, b) {
    const norm = (x) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim()
    return norm(a) === norm(b)
  }

  /**
   * 通用写值，五步：
   * ① 把语义命中解析到真正的输入控件（按字段文字常常先命中 <label>/容器，直接写 value 无效）
   * ② 走点击兜底真实聚焦（被遮罩挡住也能聚焦；只点输入类控件，避免误触提交）
   * ③ 原生 setter（contenteditable 走 innerText）+ input/change 事件
   * ④ 回读校验
   * ⑤ 校验不过 = 受控组件吞了 setter → 改用 CDP Input.insertText 走真实按键流重写一遍
   * opts.focus=false 关闭聚焦；opts.insertText=false 关闭按键兜底；opts.rect 为探测失败的兜底矩形
   */
  async _writeValue(id, tabId, selector, index, value, label, opts = {}) {
    const v = String(value ?? '')
    const idx = Number.isInteger(index) ? index : 0
    const marker = '[data-fxk-fill="1"]'

    // ① 解析到输入控件，打临时标记后后续步骤都用标记定位（避免语义选择器漂移）
    const resolveCode = '(() => {'
      + ' const isField = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || e.isContentEditable === true;'
      + ' const usable = (e) => {'
      + '   if (!e || !isField(e)) return false;'
      + '   const r = e.getBoundingClientRect();'
      + '   if (r.width < 12 || r.height < 8) return false;'
      + "   const ty = String(e.type || '').toLowerCase();"
      + "   if (ty === 'hidden' || ty === 'checkbox' || ty === 'radio' || ty === 'file') return false;"
      + '   if (e.readOnly || e.disabled) return false;'
      + "   const cs = getComputedStyle(e); return cs.visibility !== 'hidden' && cs.display !== 'none'; };"
      + ' const q = (root) => { if (!root) return null; if (usable(root)) return root;'
      + '   const direct = [...root.querySelectorAll("input,textarea,select,[contenteditable]")].find(usable);'
      + '   return direct || null; };'
      + ' let el = document.querySelectorAll(' + JSON.stringify(selector) + ')[' + idx + '];'
      + " if (!el) return { ok: false, reason: 'selector lost' };"
      + ' let node = el; let depth = 0;'
      + ' const first = q(node);'
      + ' if (first) el = first;'
      + ' else {'
      + '   while (depth < 4 && node) {'
      + "     const scope = node.closest ? node.closest('[class*=f-g-item],[class*=form-item],[class*=field-item],[class*=item-wrap],[class*=crm-form],[class*=beecraft-col],.el-form-item') : null;"
      + '     const cand = q(scope) || q(node.parentElement);'
      + '     if (cand) { el = cand; break }'
      + '     node = node.parentElement; depth++;'
      + '   }'
      + ' }'
      + ' if (!el || !isField(el)) {'
      + '   const who = el ? el.tagName.toLowerCase() + "." + String(el.className || "").slice(0, 40) : "null";'
      + "   return { ok: false, reason: '命中元素不是输入控件（' + who + '）' };"
      + ' }'
      + " document.querySelectorAll('[data-fxk-fill]').forEach((e) => e.removeAttribute('data-fxk-fill'));"
      + " el.setAttribute('data-fxk-fill', '1');"
      + " try { el.scrollIntoView({ block: 'center', inline: 'center' }) } catch (e) {}"
      + ' const r = el.getBoundingClientRect();'
      + ' return { ok: true, tag: el.tagName.toLowerCase(), editable: el.isContentEditable === true,'
      + '   rect: { x: r.left, y: r.top, w: r.width, h: r.height },'
      + '   value: el.isContentEditable ? String(el.innerText || "") : el.value };'
      + '})()'
    const resolved = await this.js(id, tabId, resolveCode, 8000).catch((e) => ({ ok: false, reason: String((e && e.message) || e) }))
    if (!resolved || !resolved.ok) {
      return { ok: false, reason: (resolved && resolved.reason) || 'resolve failed' }
    }

    // ② 真实聚焦（内置点击兜底）
    let focusVia = null
    if (opts.focus !== false) {
      try {
        const r = await this.smartPress(id, tabId, { selector: marker }, label, { ...opts, verify: false, rect: resolved.rect })
        focusVia = r.via
      } catch (e) {
        focusVia = 'failed:' + String((e && e.message) || e)
      }
    }

    // ③ 写入。默认"真实按键优先"：纷享这类受控组件的表单模型只认输入事件流，
    //    用原生 setter 改 DOM value 会出现"看着有值、提交却是空"（LESSONS 坑 5）。
    const prefer = opts.mode || 'auto' // auto | insertText | setter
    const readBack = '(() => { const el = document.querySelector(' + JSON.stringify(marker) + ');'
      + ' if (!el) return null; return el.isContentEditable === true ? String(el.innerText || "") : el.value })()'
    const typeByKeys = async () => {
      await this.js(id, tabId, '(() => { const el = document.querySelector(' + JSON.stringify(marker) + '); if (!el) return false;'
        + ' try { el.focus(); if (el.select) el.select() } catch (e) {} return true })()', 4000).catch(() => {})
      const { wc } = await this.resolveReady(id, tabId)
      await this.cdp(wc, 'Input.insertText', { text: v })
      await sleep(150)
      return await this.js(id, tabId, readBack, 4000).catch(() => null)
    }
    const doSetter = '(() => {'
      + ' const el = document.querySelector(' + JSON.stringify(marker) + ');'
      + " if (!el) return { ok: false, reason: 'target lost' };"
      + ' try { el.focus() } catch (e) {}'
      + ' const v = ' + JSON.stringify(v) + ';'
      + ' if (el.isContentEditable === true) {'
      + '   el.innerText = v;'
      + "   try { el.dispatchEvent(new InputEvent('input', { bubbles: true, data: v })) } catch (e) {}"
      + "   try { el.dispatchEvent(new Event('change', { bubbles: true })) } catch (e) {}"
      + '   return { ok: true, value: String(el.innerText || "") };'
      + ' }'
      + " const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype"
      + "   : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;"
      + " const desc = Object.getOwnPropertyDescriptor(proto, 'value');"
      + ' if (desc && desc.set) desc.set.call(el, v); else el.value = v;'
      + " try { el.dispatchEvent(new Event('input', { bubbles: true })) } catch (e) {}"
      + " try { el.dispatchEvent(new Event('change', { bubbles: true })) } catch (e) {}"
      + ' return { ok: true, value: el.value }'
      + '})()'

    let mode = null
    let written = null
    const tries = []

    if (prefer !== 'setter' && resolved.tag !== 'select') {
      const got = await typeByKeys().catch(() => null)
      tries.push({ via: 'insertText', value: got })
      if (this._valueMatches(got, v)) { mode = 'insertText'; written = got }
    }
    if (!mode && prefer !== 'insertText') {
      const r = await this.js(id, tabId, doSetter, 8000)
      if (!r || !r.ok) {
        await this.js(id, tabId, "document.querySelectorAll('[data-fxk-fill]').forEach((e) => e.removeAttribute('data-fxk-fill'))", 3000).catch(() => {})
        return { ok: false, reason: (r && r.reason) || 'setter failed', focusVia, tag: resolved.tag }
      }
      tries.push({ via: 'setter', value: r.value })
      if (this._valueMatches(r.value, v)) { mode = 'setter'; written = r.value }
    }
    // setter 写了但没写对（被格式化/裁剪），再补一次真实按键
    if (!mode && prefer === 'setter') {
      const got = await typeByKeys().catch(() => null)
      tries.push({ via: 'insertText', value: got })
      if (this._valueMatches(got, v)) { mode = 'insertText'; written = got }
    }

    await this.js(id, tabId, "document.querySelectorAll('[data-fxk-fill]').forEach((e) => e.removeAttribute('data-fxk-fill'))", 3000).catch(() => {})

    const verified = !!mode
    return {
      ok: true, mode: mode || (tries.length ? tries[tries.length - 1].via : 'none'),
      tag: resolved.tag, value: written ?? (tries.length ? tries[tries.length - 1].value : null),
      verified, focusVia,
      note: verified ? null : '值写不进去（控件拒绝输入，可能是只读/禁用/富文本），实际值见 value',
    }
  }

  async fill(id, ref, text, tabId, opts = {}) {
    const isRef = /^e\d+$/.test(String(ref || ''))
    const isAxRef = /^@\d+$/.test(String(ref || ''))
    return this.withLock(id, async () => {
      const { wc } = await this.resolveReady(id, tabId)
      const fillHud = opts.hud
        ? { ...opts.hud, value: opts.hud.value != null && opts.hud.value !== '' ? opts.hud.value : String(text ?? '').slice(0, 34) }
        : { value: String(text ?? '').slice(0, 34) }
      if (isAxRef) {
        const box = await resolveAxNodeBox(this, wc, ref)
        await this._cursor(id, tabId, box, String(ref), 'fill', ref, fillHud)
        // 优先真实点击聚焦（兼容被遮罩的输入框），失败再退到 DOM.focus。
        try {
          await this.pressAt(wc, box, ref)
        } catch {
          try { await this.cdp(wc, 'DOM.focus', { backendNodeId: box.backendNodeId }) } catch {}
        }
        const resolved = await this.cdp(wc, 'DOM.resolveNode', { backendNodeId: box.backendNodeId })
        const objectId = resolved?.object?.objectId || resolved?.objectId
        if (!objectId) throw new Error(`AX ref resolve failed: ${ref}`)
        const value = String(text ?? '')
        // 清空原值：contenteditable 走 innerText，普通控件走原生 setter。
        await this.cdp(wc, 'Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: 'function(){ if (this.isContentEditable) { this.innerText = "" }'
            + ' else { const p = this.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype'
            + ' : this.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;'
            + ' const d = Object.getOwnPropertyDescriptor(p, "value"); if (d && d.set) d.set.call(this, ""); else this.value = "" }'
            + ' try { this.focus() } catch (e) {} return true }',
          returnByValue: true,
        })
        if (value) await this.cdp(wc, 'Input.insertText', { text: value })
        await sleep(120)
        const readBack = await this.cdp(wc, 'Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: 'function(){ return this.isContentEditable ? String(this.innerText || "") : String(this.value == null ? "" : this.value) }',
          returnByValue: true,
        }).catch(() => null)
        const got = readBack?.result?.value
        const verified = this._valueMatches(got, value)
        this.record('fill', ref, value)
        return { ok: true, ref, mode: 'insertText', value: got, verified, backendNodeId: box.backendNodeId }
      }
      if (isRef) {
        await this._cursor(id, tabId, null, ref, 'fill', ref, fillHud)
        const r = await this.js(id, tabId, `(${SETVALUE})(${JSON.stringify(ref)}, ${JSON.stringify(String(text ?? ''))})`, 8000)
        if (r && r.ok) {
          // 写完值再聚焦一次：否则紧跟着的 press Enter 打在 body 上，表单不会提交
          await this.js(id, tabId, `(${FOCUS})(${JSON.stringify(ref)})`, 3000).catch(() => {})
          let value = r.value
          let mode = r.mode
          let verified = this._valueMatches(value, text)
          if (!verified && opts.insertText !== false) {
            // 受控组件吞了 setter → 真实按键输入覆盖
            const sel = '[data-fxk-ref="' + ref + '"]'
            await this.js(id, tabId, '(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return false; try { el.focus(); if (el.select) el.select() } catch (e) {} return true })()', 3000).catch(() => {})
            await this.cdp(wc, 'Input.insertText', { text: String(text ?? '') })
            await sleep(150)
            const after = await this.js(id, tabId, '(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); return el ? el.value : null })()', 3000).catch(() => null)
            if (after != null) { value = after; mode = 'insertText'; verified = this._valueMatches(after, text) }
          }
          this.record('fill', ref, String(text ?? ''))
          return { ok: true, ref, mode, value, verified }
        }
        const f = await this.js(id, tabId, `(${FOCUS})(${JSON.stringify(ref)})`, 8000)
        if (!f?.ok) throw new Error(`cannot fill: ${r?.reason || f?.reason || ref}`)
        await sleep(50)
        await this.cdp(wc, 'Input.insertText', { text: String(text ?? '') })
        await sleep(100)
        return { ok: true, ref, mode: 'insertText' }
      }
      const raw = String(ref || '').trim()
      const selHit = looksLikeSelector(raw) ? await this.querySelectorRect(id, tabId, raw) : null
      let selector = raw
      let matchedBy = 'selector'
      let index = 0
      let rect = selHit
      if (selHit) {
        index = Number.isInteger(selHit.index) ? selHit.index : 0
      } else {
        const { res } = await this.locateByText(id, ref, tabId, { preferField: true })
        selector = res.selector
        matchedBy = res.mode
        index = 0
        rect = { x: res.x, y: res.y, w: res.w, h: res.h }
      }
      if (rect) await this._cursor(id, tabId, rect, ref, 'fill', null, fillHud)
      const w = await this._writeValue(id, tabId, selector, index, text, raw, { ...opts, rect })
      if (!w.ok) {
        this.memory.drop(ElementMemory.pageKey(wc.getURL()), ref)
        throw new Error('fill failed: ' + (w.reason || 'unknown'))
      }
      this.record('fill', String(ref), String(text ?? ''))
      return {
        ok: true, target: ref, matchedBy, selector, value: w.value,
        mode: w.mode, verified: w.verified, focusVia: w.focusVia, note: w.note || null,
      }
    })
  }

  async press(id, key, tabId, opts = {}) {
    return this.withLock(id, async () => {
      const { wc } = await this.resolveReady(id, tabId)
      await this._cursor(id, tabId, null, key, 'press', null, opts?.hud || null)
      const map = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, ArrowDown: 40, ArrowUp: 38 }
      const vk = map[key] ?? key.charCodeAt(0)
      // text 字段不能省：没有它 Chromium 不会生成 char 事件，Enter 就"按下去了但没提交"。
      // 只有 Enter 和单字符键走 keyDown（会生成 char）；Tab/Backspace/方向键必须 rawKeyDown，否则会插入字符。
      const text = key === 'Enter' ? '\r' : (key.length === 1 ? key : undefined)
      const type = text ? 'keyDown' : 'rawKeyDown'
      await this.cdp(wc, 'Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, text })
      await this.cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
      await sleep(120)
      return { ok: true, key }
    })
  }

  async goto(id, url, tabId, timeout = 30000, opts = {}) {
    const { wc } = await this.resolveReady(id, tabId)
    const shortUrl = String(url || '').replace(/^https?:\/\//, '').slice(0, 40)
    await this._cursor(id, tabId, null, shortUrl, 'open', null, opts?.hud || null)
    await withTimeout(wc.loadURL(url), timeout, `goto ${url}`).catch((e) => {
      if (!/timeout/.test(String(e.message))) throw e
    })
    // 新页面加载完成后立即补注整页光效，避免导航切换把旧页面 Shadow DOM 清掉导致闪断
    await this._cursor(id, tabId, null, shortUrl, 'open', null, opts?.hud || null)
    return { ok: true, url: wc.getURL() }
  }

  async waitFor(id, { text, selector, url, ref, timeoutMs = 20000 } = {}, tabId, opts = {}) {
    await this._cursor?.(id, tabId, null, String(text || selector || url || ref || '页面就绪').slice(0, 32), 'wait', ref || null, opts?.hud || null)
    const deadline = Date.now() + timeoutMs
    const q = {
      text: text == null ? '' : String(text),
      selector: selector || '',
      url: url || '',
      ref: ref || '',
    }
    // 每 250ms 只在页面里跑一段轻量探测：不拉全页 snapshot，纯文本段落也不会漏。
    const probe = `(function(){
      var q = ${JSON.stringify(q)};
      var out = { ok: true, href: String(location.href || ''), text: true, selector: true, url: true, ref: true };
      if (q.text) out.text = String((document.body && document.body.innerText) || '').indexOf(q.text) >= 0;
      if (q.selector) {
        var el = null;
        try { el = document.querySelector(q.selector) } catch (e) {}
        if (!el) out.selector = false;
        else { var r = el.getBoundingClientRect(); out.selector = r.width > 0 && r.height > 0 }
      }
      if (q.url) out.url = String(location.href || '').indexOf(q.url) >= 0;
      if (q.ref) out.ref = !!document.querySelector('[data-fxk-ref="' + q.ref + '"]');
      out.ok = out.text && out.selector && out.url && out.ref;
      return out;
    })()`
    let last = null
    while (Date.now() < deadline) {
      last = await this.js(id, tabId, probe, 5000).catch(() => null)
      if (last && last.ok) return { ok: true, matched: ref || text || selector || url || null, url: last.href }
      await sleep(250)
    }
    return { ok: false, reason: 'timeout', lastUrl: last?.href || null }
  }

  async snapshot(id, tabId, opts = {}) {
    await this._cursor(id, tabId, null, opts.mode === 'ax' ? '无障碍树' : '页面元素', 'read', null, opts?.hud || null)
    const mode = String(opts.mode || 'dom').toLowerCase()
    return this.withLock(id, async () => {
      if (mode === 'ax') {
        try {
          const { wc } = await this.resolveReady(id, tabId)
          return await captureAxSnapshot(this, wc, opts)
        } catch {
          // Google 认证页等禁止 CDP 的场景：平稳回落到旧 DOM 快照，调用方无感。
        }
      }
      if (mode === 'text') {
        const { wc } = await this.resolveReady(id, tabId)
        const data = await extractPageText(this, wc, opts)
        return { mode: 'text', ...(data || {}) }
      }
      return this.js(id, tabId, `(${SNAP})(${JSON.stringify(opts)})`)
    })
  }

  /** 轻量正文提取（不拉整棵 DOM、不截图）。 */
  async text(id, tabId, opts = {}) {
    await this._cursor?.(id, tabId, null, '页面正文', 'read', null, opts?.hud || null)
    const { wc } = await this.resolveReady(id, tabId)
    const data = await extractPageText(this, wc, opts)
    return { mode: 'text', ...(data || {}) }
  }

  /** 悬停：支持 @N / eN / CSS 选择器 / 语义文字，只发 mouseMoved 不产生点击。 */
  async hover(id, ref, tabId, opts = {}) {
    return this.withLock(id, async () => {
      const { wc } = await this.resolveReady(id, tabId)
      const rect = await this._targetRect(id, tabId, ref, wc)
      const x = Math.round(rect.x + rect.w / 2)
      const y = Math.round(rect.y + rect.h / 2)
      await this._cursor(id, tabId, rect, String(ref), 'hover', String(ref), opts?.hud || null)
      await this.cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
      this.record('hover', String(ref), `${x},${y}`)
      return { ok: true, ref: String(ref), x, y }
    })
  }

  /**
   * 滚动：ref/selector 先 scrollIntoView；to:'top'|'bottom' 或 x/y 绝对滚动，
   * 否则按 dx/dy 相对滚动。返回滚动后的页面几何。
   */
  async scroll(id, tabId, opts = {}) {
    return this.withLock(id, async () => {
      const { wc } = await this.resolveReady(id, tabId)
      const target = String(opts.ref || opts.selector || '').trim()
      if (target) {
        if (/^@\d+$/.test(target)) {
          // resolveAxNodeBox 内部已经 DOM.scrollIntoViewIfNeeded
          await resolveAxNodeBox(this, wc, target)
        } else {
          const selector = await this._targetSelector(id, tabId, target)
          const found = await this.js(id, tabId, `(() => {
            let el = null;
            try { el = document.querySelector(${JSON.stringify(selector)}) } catch (e) {}
            if (!el) return false;
            try { el.scrollIntoView({ block: 'center', inline: 'center' }) } catch (e) {}
            return true;
          })()`, 6000)
          if (!found) throw new Error(`scroll 目标未找到: ${target}`)
        }
      }
      const to = String(opts.to || '').toLowerCase()
      const x = Number(opts.x)
      const y = Number(opts.y)
      const dx = Number(opts.dx)
      const dy = Number(opts.dy)
      const metrics = await this.js(id, tabId, `(() => {
        const to = ${JSON.stringify(to)};
        if (to === 'bottom') window.scrollTo({ top: document.documentElement.scrollHeight });
        else if (to === 'top') window.scrollTo({ top: 0 });
        else if (${Number.isFinite(x)} || ${Number.isFinite(y)}) {
          window.scrollTo({ left: ${Number.isFinite(x) ? x : 'window.scrollX'}, top: ${Number.isFinite(y) ? y : 'window.scrollY'} });
        } else {
          window.scrollBy({ left: ${Number.isFinite(dx) ? dx : 0}, top: ${Number.isFinite(dy) ? dy : 0} });
        }
        return {
          scrollX: window.scrollX, scrollY: window.scrollY,
          docH: document.documentElement.scrollHeight,
          vw: window.innerWidth, vh: window.innerHeight,
        };
      })()`, 6000)
      await this._cursor(id, tabId, null, String(opts.to || target || '滚动页面'), 'scroll', target || null, opts?.hud || null)
      this.record('scroll', target || to, JSON.stringify(metrics))
      return metrics
    })
  }

  /**
   * 原生 <select> 选择。支持 @N / eN / CSS 选择器 / 语义文字。
   * 兼容两种调用顺序：select(id, ref, { value, label }, tabId) 与 select(id, ref, tabId, opts)。
   */
  async select(id, ref, { value, label, hud } = {}, tabId) {
    // batch.js 里的调用顺序是 select(id, ref, tabId, opts)，这里做一次兼容归一化。
    if (tabId && typeof tabId === 'object') {
      const legacyOpts = tabId
      tabId = typeof arguments[2] === 'string' ? arguments[2] : undefined
      value = legacyOpts.value
      label = legacyOpts.label
      hud = legacyOpts.hud
    }
    const fn = `function(value, label) {
      const el = this;
      if (!el) return { ok: false, reason: 'not found' };
      if (String(el.tagName || '').toUpperCase() !== 'SELECT') return { ok: false, reason: 'not a select' };
      let idx = -1;
      for (let i = 0; i < el.options.length; i++) {
        const o = el.options[i];
        const text = String(o.textContent || '').replace(/\\s+/g, ' ').trim();
        if (label != null && text === String(label).replace(/\\s+/g, ' ').trim()) { idx = i; break }
        if (value != null && String(o.value) === String(value)) { idx = i; break }
      }
      if (idx < 0 && label != null) {
        const want = String(label).replace(/\\s+/g, ' ').trim();
        for (let i = 0; i < el.options.length; i++) {
          const text = String(el.options[i].textContent || '').replace(/\\s+/g, ' ').trim();
          if (text.includes(want) || want.includes(text)) { idx = i; break }
        }
      }
      if (idx < 0) return { ok: false, reason: 'option not found' };
      el.selectedIndex = idx;
      try { el.dispatchEvent(new Event('input', { bubbles: true })) } catch (e) {}
      try { el.dispatchEvent(new Event('change', { bubbles: true })) } catch (e) {}
      return { ok: true, value: el.value, label: String(el.options[idx].textContent || '').replace(/\\s+/g, ' ').trim() };
    }`
    return this.withLock(id, async () => {
      const { wc } = await this.resolveReady(id, tabId)
      const raw = String(ref || '').trim()
      let out
      if (/^@\d+$/.test(raw)) {
        const backendNodeId = wc.__fxkAxRefMap?.get?.(raw)
        if (backendNodeId == null) throw new Error(`AX ref not found: ${raw}（请重新 snapshot）`)
        const resolved = await this.cdp(wc, 'DOM.resolveNode', { backendNodeId })
        const objectId = resolved?.object?.objectId || resolved?.objectId
        if (!objectId) throw new Error(`AX ref resolve failed: ${raw}`)
        const r = await this.cdp(wc, 'Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: fn,
          arguments: [{ value }, { value: label }],
          returnByValue: true,
          awaitPromise: true,
        })
        out = r?.result?.value
      } else {
        const selector = await this._targetSelector(id, tabId, raw)
        out = await this.js(id, tabId, `(() => {
          let el = null;
          try { el = document.querySelector(${JSON.stringify(selector)}) } catch (e) {}
          if (!el) return { ok: false, reason: 'not found' };
          return (${fn}).call(el, ${JSON.stringify(value)}, ${JSON.stringify(label)});
        })()`, 6000)
      }
      if (!out?.ok) throw new Error(`select failed: ${out?.reason || 'unknown'}`)
      const selRect = typeof this._targetRect === 'function' ? await this._targetRect(id, tabId, raw, wc).catch(() => null) : null
      const selHud = hud ? { ...hud, value: hud.value || out.label || out.value } : { value: out.label || out.value }
      await this._cursor?.(id, tabId, selRect, raw, 'select', raw, selHud)
      this.record('select', raw, out.value)
      return out
    })
  }

  /** 给 <input type=file> 设置文件（支持 @N / eN / CSS 选择器 / 语义文字）。 */
  async upload(id, ref, files, tabId, opts = {}) {
    // 兼容 upload(id, ref, tabId, files) 的旧调用顺序
    if (typeof files === 'string' && Array.isArray(tabId)) {
      const t = files
      files = tabId
      tabId = t
    }
    const list = (Array.isArray(files) ? files : [files]).map(String).filter(Boolean)
    if (!list.length) throw new Error('upload 缺少 files')
    return this.withLock(id, async () => {
      const { wc } = await this.resolveReady(id, tabId)
      const raw = String(ref || '').trim()
      await this._cursor?.(id, tabId, null, raw, 'upload', raw, opts?.hud || { value: `${list.length} 个文件` })
      let backendNodeId = null
      let nodeId = null
      if (/^@\d+$/.test(raw)) {
        backendNodeId = wc.__fxkAxRefMap?.get?.(raw) ?? null
        if (backendNodeId == null) throw new Error(`AX ref not found: ${raw}（请重新 snapshot）`)
      } else {
        const selector = await this._targetSelector(id, tabId, raw)
        const doc = await this.cdp(wc, 'DOM.getDocument', { depth: 0 })
        const rootId = doc?.root?.nodeId
        if (rootId == null) throw new Error('DOM.getDocument 失败')
        const q = await this.cdp(wc, 'DOM.querySelector', { nodeId: rootId, selector })
        if (!q?.nodeId) throw new Error(`upload 目标未找到: ${selector}`)
        nodeId = q.nodeId
        try {
          const desc = await this.cdp(wc, 'DOM.describeNode', { nodeId })
          backendNodeId = desc?.node?.backendNodeId ?? null
        } catch {}
      }
      const params = backendNodeId != null ? { backendNodeId, files: list } : { nodeId, files: list }
      await this.cdp(wc, 'DOM.setFileInputFiles', params)
      this.record('upload', raw, list.join(','))
      return { ok: true, files: list, backendNodeId }
    })
  }

  /** 页签历史导航：back / forward / reload（兼容 Electron 44 的 navigationHistory）。 */
  async navigateHistory(id, tabId, dir = 'back', opts = {}) {
    const d = String(dir || 'back').toLowerCase()
    if (!['back', 'forward', 'reload'].includes(d)) throw new Error(`未知导航方向: ${dir}`)
    return this.withLock(id, async () => {
      const { wc } = await this.resolveReady(id, tabId)
      await this._cursor?.(id, tabId, null, d === 'back' ? '后退' : (d === 'forward' ? '前进' : '刷新'), d, null, opts?.hud || null)
      if (d === 'reload') {
        const r = wc.reload?.()
        if (r && typeof r.then === 'function') await r
      } else {
        const history = wc.navigationHistory
        const fn = d === 'back' ? history?.goBack : history?.goForward
        let r
        if (typeof fn === 'function') r = fn.call(history)
        else if (d === 'back' && typeof wc.goBack === 'function') r = wc.goBack()
        else if (d === 'forward' && typeof wc.goForward === 'function') r = wc.goForward()
        else throw new Error(`当前 webContents 不支持 ${d}`)
        if (r && typeof r.then === 'function') await r
      }
      return { ok: true, dir: d, url: wc.getURL?.() || '' }
    })
  }

  /** 页签级观测：挂载诊断、可选更新弹窗策略、返回并可按需清空记录。 */
  async diagnostics(id, tabId, { clear = false, dialogPolicy } = {}) {
    const { wc } = await this.resolveReady(id, tabId)
    attachDiagnostics(wc)
    if (dialogPolicy) setDialogPolicy(wc, dialogPolicy)
    return getDiagnostics(wc, { clear })
  }

  /** 批量步骤执行（纯 Node 的 batch.js，能力通过 this 回调）。 */
  async batch(id, tabId, spec) {
    return runBatch(this, id, tabId, spec)
  }


  /**
   * 把页签临时摆到台前。CDP 的 Page.captureScreenshot 只在页面真有帧可捕时立刻返回；
   * 停在后台（opacity:0 停放）的 webview 会一直等，实测要 10 秒级甚至挂死。
   * 返回恢复用的原状态（本来就可见则返回 null）。
   */
  async showTab(id, tabId) {
    const c = this.manager.get(id)
    if (!c) return null
    const tid = tabId || c.activeTabId
    const prev = { containerId: this.manager.activeId, tabId: c.activeTabId }
    const already = this.manager.activeId === id && c.activeTabId === tid
    this.manager.power?.thaw?.(tid)
    if (already) {
      await this.manager.ensureTabReady(tid).catch(() => false)
      this.manager.power?.refresh?.(tid)
      await sleep(80)
      return null
    }
    this.manager.activateTab(id, tid)
    await this.manager.ensureTabReady(tid).catch(() => false)
    await sleep(320)
    return prev
  }

  restoreTab(prev) {
    if (!prev || !prev.containerId) return
    this.manager.activateContainer(prev.containerId)
    if (prev.tabId) this.manager.activateTab(prev.containerId, prev.tabId)
  }

  async screenshot(id, tabId, opts = {}) {
    const c = this.manager.get(id)
    const tid = this.pickTabId(id, tabId)
    // 截图不经过 resolve，这里单独点亮标记：截图往往发生在任务中途，用户能看见是谁在动
    try { this.manager.markAgentActive?.(c?.id || id, tid || c?.activeTabId || null, 'screenshot', currentActor()) } catch {}
    // 静默优先：停放的 webview 也能直接 CDP 截图（实测约 1.6s），
    // 这样截图不需要把页签摆到台前，用户界面不会闪动。
    // opts.foreground === true 时仍走「摆到台前」的老路（调试用）。
    if (opts.foreground !== true) {
      try {
        return await this._shot(id, tid, opts)
      } catch (e) {
        this.lastShotError = String((e && e.message) || e)
        console.log('[shot] 静默截图失败，回落到前台摆页签:', this.lastShotError)
      }
    }
    const prev = await this.showTab(id, tid)
    try {
      return await this._shot(id, tid, opts)
    } finally {
      this.restoreTab(prev)
    }
  }
  /* ---------------- 自由截图（整页 / 元素 / 任意区域 + 标注） ---------------- */

  async waitReady(wc, timeoutMs = 8000) {
    if (!wc.isLoading()) { await sleep(80); return }
    await new Promise((resolve) => {
      let done = false
      const fin = () => { if (done) return; done = true; resolve() }
      wc.once('did-finish-load', fin)
      wc.once('did-fail-load', fin)
      setTimeout(fin, timeoutMs)
    })
    await sleep(120)
  }

  /** 页面几何：{ vw, vh, scrollX, scrollY, docW, docH, dpr, rect? } */
  async regionOf(wc, selector) {
    const res = await this.jsIn(wc, `(${REGION})(${JSON.stringify({ selector: selector || null })})`, 8000)
    if (!res || res.ok === false) throw new Error((res && res.reason) || 'region probe failed')
    return res
  }

  /**
   * 元素矩形（页面坐标）。
   * 找元素顺序：CSS 选择器 → 按文字精确匹配任意元素（标题/单元格都行）→ 语义定位（只认可点控件，带记忆）。
   */
  async rectOf(wc, q = {}, id, tabId) {
    if (q.selector) {
      const reg = await this.regionOf(wc, q.selector)
      return reg.rect || null
    }
    if (!q.text) return null
    const hit = await this.jsIn(wc, `(${FINDTEXT})(${JSON.stringify(String(q.text))})`, 6000).catch(() => null)
    if (hit && hit.rect) return hit.rect
    if (id) {
      try {
        const sel = (await this.locateByText(id, q.text, tabId)).res.selector
        const reg = await this.regionOf(wc, sel)
        return reg.rect || null
      } catch { return null }
    }
    return null
  }

  /**
   * 截图。opts:
   *   full: true            整页（含滚动区）
   *   selector / text       只截某个元素（自动加 padding）
   *   clip: [x,y,w,h]       页面坐标的任意区域
   *   (都不传)              截当前可视区
   *   scale                 放大倍数，默认 1（2 = 高清，适合写手册）
   *   padding               元素截图外扩，默认 8
   *   annotations: []       标注数组，见 annotate.js；带 selector/text 的会自动定位换算
   *   save: false           不落盘；name 自定义文件名前缀
   * 返回 { buffer, path, width, height, area, scale, annotated, annotations, bytes, url, ms }
   */
  async _shot(id, tabId, opts = {}) {
    const t0 = Date.now()
    const { t, wc } = await this.resolveReady(id, tabId)
    await this.waitReady(wc)
    const tRegion = Date.now()
    let reg = await this.regionOf(wc, opts.selector || null)
    // 只给了文字时也要能把区域定到那个元素上
    if (!reg.rect && opts.text) {
      const rect = await this.rectOf(wc, { text: opts.text }, id, t.id)
      if (rect) reg = Object.assign({}, reg, { rect })
    }
    const msRegion = Date.now() - tRegion
    const pad = Number(opts.padding == null ? 8 : opts.padding)
    let area
    if (opts.full) area = { x: 0, y: 0, w: reg.docW, h: reg.docH }
    else if (opts.clip) area = normClip(opts.clip)
    else if (reg.rect) area = { x: reg.rect.x - pad, y: reg.rect.y - pad, w: reg.rect.w + pad * 2, h: reg.rect.h + pad * 2 }
    else area = { x: reg.scrollX, y: reg.scrollY, w: reg.vw, h: reg.vh }
    area = clampArea(area, reg)
    const scale = Math.min(4, Math.max(0.5, Number(opts.scale || 1)))
    const format = opts.format === 'jpeg' ? 'jpeg' : 'png'
    const clip = { x: area.x, y: area.y, width: area.w, height: area.h, scale }
    const params = { format, fromSurface: true, captureBeyondViewport: !!opts.full, clip }
    let r = null
    const tCap = Date.now()
    try {
      r = await withTimeout(this.cdp(wc, 'Page.captureScreenshot', params), 9000, 'captureScreenshot')
    } catch (err) {
      // captureBeyondViewport 在部分页面/未加载完时会挂，退回可视区截图
      r = await withTimeout(this.cdp(wc, 'Page.captureScreenshot', { format, clip }), 9000, 'captureScreenshot#2')
    }
    const msCapture = Date.now() - tCap
    const png = Buffer.from((r && r.data) || '', 'base64')
    if (!png.length) throw new Error('screenshot empty')

    const src = Array.isArray(opts.annotations) ? opts.annotations : []
    const list = []
    for (const raw of src) {
      const a = Object.assign({}, raw)
      const q = a.selector || a.text ? { selector: a.selector, text: a.text } : null
      const rect = q ? await this.rectOf(wc, q, id, t.id) : null
      if (rect) {
        const p = Number(a.padding == null ? 4 : a.padding)
        if (!a.type) a.type = 'rect'
        a.x = (rect.x - area.x - p) * scale
        a.y = (rect.y - area.y - p) * scale
        a.w = (rect.w + p * 2) * scale
        a.h = (rect.h + p * 2) * scale
        if (a.label == null && q.text) a.label = String(q.text)
      } else {
        for (const k of ['x', 'y', 'w', 'h', 'x1', 'y1', 'x2', 'y2', 'r']) {
          if (typeof a[k] === 'number') a[k] = a[k] * scale
        }
      }
      if (a.label != null) a.label = String(a.label)
      list.push(a)
    }
    const width = Math.round(area.w * scale)
    const height = Math.round(area.h * scale)
    const tAnn = Date.now()
    const out = list.length ? await annotate(png, list, { width, height, scale }) : png
    const msAnnotate = Date.now() - tAnn

    let file = null
    if (opts.save !== false) {
      const dir = path.join(this.manager.memoryDir || process.cwd(), 'screenshots')
      fs.mkdirSync(dir, { recursive: true })
      const d = new Date()
      const p2 = (n) => String(n).padStart(2, '0')
      const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`
      const slug = String(opts.name || 'shot').replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 40) || 'shot'
      file = path.join(dir, `${stamp}-${slug}.png`)
      fs.writeFileSync(file, out)
      try {
        // 顺手放一份标注模板：人工改完坐标就能用 fxkctl annotate 重新出图
        const tpl = {
          image: file,
          url: wc.getURL(),
          note: '改 annotations 后用 fxkctl annotate <png> <本文件> 重新出图；坐标是相对本图的 CSS 像素',
          examples: [
            { type: 'rect', text: '保存', label: '1' },
            { type: 'arrow', x1: 100, y1: 200, x2: 300, y2: 120, color: '#ef4444', label: '看这里' },
            { type: 'badge', x: 40, y: 40, label: '1', color: '#f59e0b' },
            { type: 'text', x: 30, y: 520, text: '说明文字', color: '#111111' }
          ],
          annotations: list.length ? list : []
        }
        fs.writeFileSync(file.replace(/\.png$/, '.ann.json'), JSON.stringify(tpl, null, 2))
      } catch { /* 模板失败不影响截图 */ }
      // 自动清理历史截图，只保留最新 100 张（防止 screenshots/ 无限增长到数百 MB）
      try {
        const pngs = fs.readdirSync(dir)
          .filter((f) => f.endsWith('.png'))
          .map((f) => {
            const p = path.join(dir, f)
            let mt = 0
            try { mt = fs.statSync(p).mtimeMs } catch {}
            return { f, p, mt }
          })
          .sort((a, b) => b.mt - a.mt)
        for (const old of pngs.slice(100)) {
          try { fs.unlinkSync(old.p) } catch {}
          try { fs.unlinkSync(old.p.replace(/\.png$/, '.ann.json')) } catch {}
        }
      } catch {}
    }
    return {
      buffer: out, path: file, width, height, area, scale,
      annotated: list.length > 0, annotations: list.length, bytes: out.length,
      container: id, tab: t.id, url: wc.getURL(), ms: Date.now() - t0,
      timing: { region: msRegion, capture: msCapture, annotate: msAnnotate },
    }
  }

  format(data, c, t) {
    if (data?.mode === 'ax') {
      return formatAxSnapshot(data, {
        containerName: c?.name,
        title: t?.title || data.title,
        url: data.url,
      })
    }
    if (data?.mode === 'text') {
      return [
        `[${c?.name || 'container'}] ${t?.title || data.title || ''}`,
        `url: ${data.url || ''}`,
        '---',
        String(data.text || ''),
      ].join('\n')
    }
    const lines = []
    lines.push(`[${c?.name || 'container'}] ${t?.title || data.title || ''}`)
    lines.push(`url: ${data.url}`)
    lines.push(`title: ${data.title}`)
    lines.push('---')
    for (const e of data.elements) {
      const flags = []
      if (e.disabled) flags.push('disabled')
      if (e.checked) flags.push('checked')
      if (e.type) flags.push(e.type)
      const val = e.value ? ` value="${e.value}"` : ''
      const fl = flags.length ? ` (${flags.join(', ')})` : ''
      lines.push(`${e.ref.padEnd(5)} ${e.role.padEnd(10)} "${e.name || '-'}"${val}${fl}`)
    }
    if (data.truncated) lines.push('... (truncated)')
    return lines.join('\n')
  }
}
