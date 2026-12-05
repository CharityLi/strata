import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { app, nativeImage, webContents as allWebContents } from 'electron'
import { WebSocketServer } from 'ws'
import { Driver } from './driver.js'
import { Audit } from './audit.js'
import { ScriptStore, runScript, scriptFromOps } from './scripts.js'
import { AGENT_GROUP_COLOR, AGENT_AUTO_GROUP } from '../container-manager.js'
import { buildDocx, buildPptx, imageSize } from './manual.js'
import { annotate } from './annotate.js'
import { resolveWebRtcMode } from '../webrtc-policy.js'
import { windowShot } from './window-shot.js'
import { readBody, send } from './gateway/http.js'
import { wakeTab, safeFileName } from './gateway/util.js'
import { readImage } from './gateway/images.js'
import { buildManual } from './gateway/manual-build.js'
import { makeResolver } from './gateway/resolver.js'
import { actorOf, runAs, currentActor } from './actor.js'
import { TOOLS } from './gateway/tools.js'
import { handleDebugViews } from './gateway/debug-views.js'

const PREFERRED_PORT = Number(process.env.FXK_GATEWAY_PORT || 7331)
const HOST = '127.0.0.1'

/**
 * 只读端点：用户手动暂停 Agent 网关后仍然放行，
 * 前端才能探状态、排查视图问题（以及 /health 探活）。
 */
function isReadOnlyGatewayPath(p, method) {
  if (p === '/health') return true
  if (p.startsWith('/debug/')) return true
  if (p === '/containers' && method === 'GET') return true
  return false
}



/**
 * 容器寻址：Agent 手里可能只有名称或序号，不一定记得住 c_xxxx。
 * 支持：容器 id / 完整名称 / 名称片段 / 从 1 开始的序号 / 省略（=当前容器或唯一容器）。
 */
/**
 * 激活页签后一定要唤醒：被 power 冻结过的页签不 resume，画面会停在旧帧——
 * 看到的是旧内容，点得动却不刷新。这里统一在激活路径上补 thaw + 强制重绘。
 */



// 把一组步骤（截图 + 说明 + 标注）合成 Word / PPT 操作手册



export async function startGateway({ manager, viewHost }) {
  const userData = app.getPath('userData')
  const tokenFile = path.join(userData, 'gateway-token.txt')
  const infoFile = path.join(userData, 'gateway.json')

  let token = process.env.FXK_TOKEN || ''
  if (!token) { try { token = fs.readFileSync(tokenFile, 'utf8').trim() } catch {} }
  if (!token) {
    token = crypto.randomBytes(24).toString('hex')
    fs.writeFileSync(tokenFile, token, { mode: 0o600 })
  }

  const driver = new Driver(manager)
  manager.onAgentActivityCleared = ({ containerId, tabId, actor }) => {
    void driver.clearOverlay(containerId, tabId, actor)
  }
  const resolveContainer = makeResolver(manager)
  const audit = new Audit(path.join(userData, 'audit'))
  const scripts = new ScriptStore(path.join(userData, 'scripts.json'))
  const sockets = new Set()
  /** 用户手动暂停（F6）：暂停后除只读端点外一律 423，Agent 侧能明确知道“人被接管了” */
  let paused = false

  const silentByDefault = () => manager.readSettings().silentAgent !== false
  // Agent 每次通过网关碰某个容器，都点亮容器栏标记，并留一行日志便于回溯“谁在什么时候动了哪个容器”。
  const touchAgent = (containerId, tabId = null, op = 'operate', detail = '') => {
    if (!containerId) return
    try { manager.markAgentActive?.(containerId, tabId, op, currentActor(), detail) } catch {}
    try { console.log('[agent]', op, containerId, tabId ? 'tab=' + tabId : '') } catch {}
  }
  const readBodySafe = async (req) => { try { return (await readBody(req)) || {} } catch { return {} } }
  const authed = (req, url) => {
    if (!token) return true
    const h = req.headers['authorization'] || ''
    if (h.startsWith('Bearer ') && h.slice(7).trim() === token) return true
    if (req.headers['x-fxk-token'] === token) return true
    if (url.searchParams.get('token') === token) return true
    return false
  }

  const handleRoute = async (req, res) => {
    const url = new URL(req.url, `http://${HOST}`)
    const p = url.pathname
    const method = req.method
    if (method === 'OPTIONS') return send(res, 204, '')

    if (p === '/health') {
      return send(res, 200, { ok: true, name: 'Strata', app: 'strata-browser', version: app.getVersion(), containers: manager.list().length, webrtc: resolveWebRtcMode() })
    }
    if (!authed(req, url)) return send(res, 401, { ok: false, error: 'unauthorized' })

    // 手动暂停：写操作 / 页面控制一律拦下（只读端点已在上面的 isReadOnlyGatewayPath 白名单里）
    if (paused && !isReadOnlyGatewayPath(p, method)) {
      return send(res, 423, { ok: false, error: 'Agent 网关已由用户手动暂停' })
    }

    if (p === '/containers' && method === 'GET') {
      return send(res, 200, { ok: true, containers: manager.list(), activeId: manager.activeId, mode: manager.mode })
    }

    if (p === '/containers' && method === 'POST') {
      const body = await readBody(req)
      // 静默：建完容器把界面切回用户原来在看的那个容器（默认不打扰）
      const prevActive = manager.activeId
      const c = manager.createContainer(body)
      if (body.foreground !== true && prevActive && prevActive !== c.id) {
        try { manager.activateContainer(prevActive) } catch {}
      }
      audit.log({ actor: 'agent', action: 'container.create', container: c.id, detail: body })
      return send(res, 200, { ok: true, container: c, silent: body.foreground !== true })
    }

    if (p === '/debug/layout' && method === 'GET') {
      return send(res, 200, manager.layoutDebug())
    }
    if (p === '/debug/window' && method === 'GET') {
      const win = manager.win
      if (!win) return send(res, 500, { ok: false, error: 'no window' })
      let saved = null
      try { saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'window-state.json'), 'utf8')) } catch {}
      const { screen } = await import('electron')
      return send(res, 200, {
        ok: true,
        bounds: win.getBounds(),
        normalBounds: win.getNormalBounds(),
        isMaximized: win.isMaximized(),
        isFullScreen: win.isFullScreen(),
        visibleOnAllWorkspaces: win.isVisibleOnAllWorkspaces(),
        displayId: screen.getDisplayMatching(win.getBounds()).id,
        displays: screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea })),
        saved,
      })
    }
    if (p === '/debug/window/set' && method === 'POST') {
      const win = manager.win
      if (!win) return send(res, 500, { ok: false, error: 'no window' })
      const b = await readBody(req)
      if (b.maximized === true) win.maximize()
      if (b.maximized === false) win.unmaximize()
      if (b.fullScreen === true) win.setFullScreen(true)
      if (b.fullScreen === false) win.setFullScreen(false)
      if (typeof b.allWorkspaces === 'boolean') { win.setVisibleOnAllWorkspaces(b.allWorkspaces); manager.windowState?.saveNow?.() }
      if (typeof b.width === 'number' || typeof b.x === 'number') {
        const cur = win.getBounds()
        win.setBounds({ x: b.x ?? cur.x, y: b.y ?? cur.y, width: b.width ?? cur.width, height: b.height ?? cur.height })
      }
      manager.windowState?.saveNow?.()
      return send(res, 200, { ok: true, bounds: win.getBounds() })
    }
    if (p === '/debug/window/quit' && method === 'POST') {
      send(res, 200, { ok: true })
      setTimeout(() => app.quit(), 120)
      return
    }
    if (p === '/debug/cdp' && method === 'POST') {
      const b = await readBody(req)
      const c = manager.get(b.container)
      if (!c) return send(res, 404, { ok: false, error: 'container not found' })
      const t = b.tab ? c.tabs.get(b.tab) : c.tabs.get(c.activeTabId)
      if (!t) return send(res, 400, { ok: false, error: 'tab not found' })
      // 后台唤醒懒加载的页签，避免调用方为了拿 webContents 先切前台
      await manager.ensureTabReady(t.id)
      const wcId = manager.webContentsIdOf(t.id)
      const wc = wcId ? (await import('electron')).webContents.fromId(wcId) : null
      if (!wc) return send(res, 400, { ok: false, error: 'webview not ready' })
      const t0 = Date.now()
      touchAgent(c.id, t.id, 'cdp', b.method)
      try {
        const out = await driver.cdp(wc, b.method, b.params || {})
        if (b.method === 'Page.captureScreenshot') {
          return send(res, 200, { ok: true, ms: Date.now() - t0, bytes: Buffer.from(out.data || '', 'base64').length })
        }
        return send(res, 200, { ok: true, ms: Date.now() - t0, out })
      } catch (e) {
        return send(res, 500, { ok: false, ms: Date.now() - t0, error: String(e.message || e) })
      }
    }
    // 页面滚轮缩放的注入测试入口：走 wc.sendInputEvent（和真实鼠标同一个入口，才会触发 before-mouse-event）
    if (p === '/debug/wheel') {
      const b = method === 'POST' ? await readBodySafe(req) : Object.fromEntries(url.searchParams)
      let cid = b.container
      try { cid = b.container ? resolveContainer(b.container) : manager.activeId }
      catch (e) { return send(res, 200, { ok: false, reason: String(e && e.message) }) }
      const c = manager.get(cid)
      const t = c && (b.tab ? c.tabs.get(b.tab) : c.tabs.get(c.activeTabId))
      if (!t) return send(res, 200, { ok: false, reason: 'tab not found' })
      await manager.ensureTabReady(t.id)
      const wid = manager.webContentsIdOf(t.id)
      const wc = wid ? (await import('electron')).webContents.fromId(wid) : null
      if (!wc) return send(res, 200, { ok: false, reason: 'no webContents' })
      const mods = Array.isArray(b.modifiers) ? b.modifiers : (b.mod === 'control' ? ['control'] : ['meta'])
      const dy = Number.isFinite(Number(b.deltaY)) ? Number(b.deltaY) : -120
      wc.sendInputEvent({ type: 'mouseWheel', x: Number(b.x) || 400, y: Number(b.y) || 300, deltaX: 0, deltaY: dy, canScroll: false, modifiers: mods })
      touchAgent(cid, t.id, 'wheel', `deltaY=${dy}`)
      return send(res, 200, { ok: true, sent: { deltaY: dy, modifiers: mods }, zoom: manager.tabZoom(t.id), wheelEvents: globalThis.__fxkZoomStats?.wheel ?? null })
    }
    // 页面缩放：GET 探测（快捷键是否已挂、当前比例），POST 执行放大/缩小/复位
    if (p === '/debug/zoom') {
      const b = method === 'POST' ? await readBodySafe(req) : Object.fromEntries(url.searchParams)
      let cid = b.container
      try { cid = b.container ? resolveContainer(b.container) : manager.activeId }
      catch (e) { return send(res, 200, { ok: false, reason: String(e && e.message) }) }
      const c = manager.get(cid)
      const t = c && (b.tab ? c.tabs.get(b.tab) : c.tabs.get(c.activeTabId))
      if (!t) return send(res, 200, { ok: false, reason: 'tab not found' })
      if (method === 'GET') {
        const wid = manager.webContentsIdOf(t.id)
        const wc = wid ? (await import('electron')).webContents.fromId(wid) : null
        return send(res, 200, {
          ok: true, tab: t.id,
          hasWc: !!wc,
          remembered: manager.tabZoom(t.id),
          liveFactor: wc ? wc.getZoomFactor() : null,
          hooked: wc ? !!wc.__fxkZoom : false,
          listeners: wc ? wc.listenerCount('before-input-event') : 0,
          wheelHooked: wc ? !!wc.__fxkWheelZoom : false,
          wheelEvents: globalThis.__fxkZoomStats?.wheel ?? null,
          wheelLast: globalThis.__fxkZoomStats?.lastDir ?? null,
          wheelByMouse: globalThis.__fxkZoomStats?.byMouse ?? null,
          wheelByChanged: globalThis.__fxkZoomStats?.byChanged ?? null,
          wheelByPreload: globalThis.__fxkZoomStats?.byPreload ?? null,
        })
      }
      await manager.ensureTabReady(t.id)
      const wid = manager.webContentsIdOf(t.id)
      const wc = wid ? (await import('electron')).webContents.fromId(wid) : null
      if (!wc) return send(res, 200, { ok: false, reason: 'no webContents' })
      const mode = b.mode === 'out' || b.mode === 'reset' ? b.mode : 'in'
      const cur = manager.tabZoom(t.id)
      const next = mode === 'reset' ? 1 : Math.min(3, Math.max(0.3, Math.round((cur + (mode === 'in' ? 0.1 : -0.1)) * 100) / 100))
      try { wc.setZoomFactor(next) } catch (e) { return send(res, 200, { ok: false, reason: String(e && e.message) }) }
      manager.setTabZoom(t.id, next)
      touchAgent(cid, t.id, 'zoom', `${mode}:${Math.round(next * 100)}%`)
      // 壳层右下角气泡提示（和快捷键路径一致）
      try { manager.win?.webContents.send('fxk:zoom-hint', { percent: Math.round(next * 100), tabId: t.id }) } catch {}
      return send(res, 200, { ok: true, mode, percent: Math.round(next * 100), tab: t.id })
    }

    if (p === '/debug/agent-badge' && method === 'POST') {
      const b = await readBody(req)
      const style = String(b?.style || '').trim()
      const next = manager.patchSettings({ agentBadgeStyle: style })
      try { manager.win?.webContents.send('fxk:agent-badge', next.agentBadgeStyle) } catch {}
      return send(res, 200, { ok: true, style: next.agentBadgeStyle, styles: ['combo'] })
    }
    if (p === '/debug/agent-activity' && method === 'GET') {
      return send(res, 200, { ok: true, active: manager.agentActivitySnapshot(), ...manager.agentActivityState() })
    }
    if (p === '/debug/agent-activity' && method === 'POST') {
      const b = await readBody(req)
      const id = b?.container || manager.activeId
      const cAct = manager.get(id)
      const rec = b?.on === false ? manager.setAgentActive(id, false) : manager.setAgentActive(id, true, b?.op || 'preview')
      if (b?.on !== false && cAct?.activeTabId) {
        void driver._cursor(id, b?.tab || cAct.activeTabId, null, b?.op || '预览接管光效', 'open', null, b?.hud || null)
      }
      return send(res, 200, { ok: true, container: id, rec })
    }
    if (p === '/debug/power' && method === 'GET') {
      const pm = manager.power
      return send(res, 200, { ok: true, ...(pm ? pm.stats() : { disabled: true }) })
    }
    if (p === '/debug/power/sweep' && method === 'POST') {
      const pm = manager.power
      if (!pm) return send(res, 500, { ok: false })
      const frozenNow = pm.sweep()
      return send(res, 200, { ok: true, frozenNow, ...pm.stats() })
    }
    if (p === '/debug/power/idle' && method === 'POST') {
      const pm = manager.power
      if (!pm) return send(res, 500, { ok: false })
      const b = await readBody(req)
      pm.setIdleMs(b?.idleMs)
      return send(res, 200, { ok: true, ...pm.stats() })
    }
    if (p === '/debug/power/guard' && method === 'POST') {
      const b = await readBody(req)
      const out = await manager.power?.guardBlank?.(b.tab, { reload: b.reload === true })
      return send(res, 200, { ok: true, result: out })
    }
    if (p === '/debug/power/hardreset' && method === 'POST') {
      const pm = manager.power
      const b = await readBody(req)
      pm?.setHardResetMs?.(Number(b.ms || 0))
      return send(res, 200, { ok: !!pm, hardResetMs: pm?.getHardResetMs?.() ?? null })
    }
    if (p === '/debug/power/freeze' && method === 'POST') {
      const pm = manager.power
      if (!pm) return send(res, 500, { ok: false })
      const b = await readBody(req)
      const target = b?.tab || null
      const froze = target && pm.freeze(target, 'manual') ? [target] : []
      return send(res, 200, { ok: true, froze, ...pm.stats() })
    }
    if (p === '/debug/power/thaw' && method === 'POST') {
      const pm = manager.power
      if (!pm) return send(res, 500, { ok: false })
      const b = await readBody(req)
      if (b?.tab) pm.thaw(b.tab)
      return send(res, 200, { ok: true, ...pm.stats() })
    }
    if (p === '/debug/ui-eval' && method === 'POST') {
      const win = manager.win
      if (!win || win.isDestroyed()) return send(res, 500, { ok: false })
      const b = await readBody(req)
      try {
        const out = await win.webContents.executeJavaScript(String(b?.code || 'null'), true)
        return send(res, 200, { ok: true, out })
      } catch (e) {
        return send(res, 500, { ok: false, error: String(e.message || e) })
      }
    }
    if (p === '/debug/mem' && method === 'GET') {
      // 内存明细：直接读 app.getAppMetrics()（每个 Chromium 进程一行），并标注哪一行是哪个网页
      try {
        const metrics = (app.getAppMetrics() || []).map((m) => ({
          pid: m.pid, type: m.type, mb: Math.round((m.memory?.workingSetSize || 0) / 1024),
        }))
        // 0.5.21 起页面由主进程 WebContentsView 承载，它的 webContents 不是 'webview' 类型，
        // 原来只按 getType() === 'webview' 过滤会让 views 恒为 0（内存页的页面标注也全丢）。
        // 改成「先认 tabWc 里登记的页面 webContents，再用 webview 类型兜底」。
        const pageWcs = []
        try {
          const seen = new Set()
          for (const wcId of (manager.tabWc ? [...manager.tabWc.values()] : [])) {
            if (seen.has(wcId)) continue
            seen.add(wcId)
            const wc = allWebContents.fromId(wcId)
            if (!wc || wc.isDestroyed()) continue
            pageWcs.push(wc)
          }
          for (const wc of allWebContents.getAllWebContents() || []) {
            if (wc.isDestroyed() || seen.has(wc.id)) continue
            if (wc.getType() === 'webview') { seen.add(wc.id); pageWcs.push(wc) }
          }
        } catch {}
        const views = pageWcs.map((wc) => {
          let url = ''; let pid = 0
          try { url = wc.getURL() || '' } catch {}
          try { pid = wc.getOSProcessId ? wc.getOSProcessId() : wc.getProcessId() } catch {}
          return { wcId: wc.id, pid, url: url.slice(0, 120) }
        })
        const byPid = new Map(views.map((v) => [v.pid, v]))
        return send(res, 200, {
          ok: true,
          totalMb: metrics.reduce((s, m) => s + m.mb, 0),
          views: views.length,
          rows: metrics.map((m) => ({ ...m, url: byPid.get(m.pid)?.url || '' })).sort((a, b) => b.mb - a.mb),
        })
      } catch (e) {
        return send(res, 500, { ok: false, error: String((e && e.message) || e) })
      }
    }
    if (p === '/debug/rect-shot' && method === 'GET') {
      // 按 DOM 矩形（或 selector）裁一张壳页面局部图，用于视觉验收侧栏/顶栏这类小控件区域。
      const win = manager.win
      if (!win || win.isDestroyed()) return send(res, 500, { ok: false, error: 'no window' })
      try {
        let rect = null
        const sel = url.searchParams.get('selector')
        if (sel) {
          const code = '(() => { const e = document.querySelector(' + JSON.stringify(sel) + "); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } })()"
          rect = await win.webContents.executeJavaScript(code, true)
          if (!rect) return send(res, 404, { ok: false, error: 'selector not found' })
        } else {
          rect = {
            x: Number(url.searchParams.get('x') || 0),
            y: Number(url.searchParams.get('y') || 0),
            w: Number(url.searchParams.get('w') || 400),
            h: Number(url.searchParams.get('h') || 600),
          }
        }
        const scale = Number(url.searchParams.get('scale') || 2)
        const img = await win.webContents.capturePage({ x: rect.x, y: rect.y, width: Math.max(1, rect.w), height: Math.max(1, rect.h) })
        const out = scale > 0 ? img.resize({ width: Math.round(rect.w * scale) }) : img
        return send(res, 200, { ok: true, rect, base64: out.toPNG().toString('base64') })
      } catch (e) {
        return send(res, 500, { ok: false, error: String((e && e.message) || e) })
      }
    }
    if (p === '/debug/html-shot' && method === 'GET') {
      // 整窗截图。带 tab/container 时会把该页签的最新帧合成进视口矩形，
      // 因为停放在后台（opacity:0）的 webview 合成器不出新帧，窗口截图只会拿到旧帧。
      const win = manager.win
      if (!win || win.isDestroyed()) return send(res, 500, { ok: false })
      const cRef = url.searchParams.get('container')
      const tabQ = url.searchParams.get('tab') || null
      const compose = url.searchParams.get('compose') === '1' || !!tabQ
      const crop = url.searchParams.get('crop') === '1'
      try {
        const cid = cRef ? resolveContainer(cRef) : manager.activeId
        const out = await windowShot(manager, driver, {
          containerId: cid,
          tabId: tabQ || undefined,
          compose,
          crop,
        })
        // probe=0.5,0.5（归一化，相对视口矩形）→ 顺便在主进程采样像素，方便自动化校验画面是否真是新帧
        let probe = null
        try {
          const spec = url.searchParams.get('probe')
          if (spec !== '0' && out.rect && out.base64) {
            const [fx, fy] = (spec || '0.5,0.5').split(',').map((n) => Number(n))
            const img = nativeImage.createFromBuffer(Buffer.from(out.base64, 'base64'))
            const size = img.getSize()
            const bmp = img.toBitmap() // BGRA
            const inner = win.getContentBounds()
            const sx = size.width / Math.max(1, inner.width)
            const sy = size.height / Math.max(1, inner.height)
            const px = Math.round((out.rect.x + out.rect.w * (Number.isFinite(fx) ? fx : 0.5)) * sx)
            const py = Math.round((out.rect.y + out.rect.h * (Number.isFinite(fy) ? fy : 0.5)) * sy)
            if (px >= 0 && py >= 0 && px < size.width && py < size.height) {
              const i = (py * size.width + px) * 4
              probe = { x: px, y: py, b: bmp[i], g: bmp[i + 1], r: bmp[i + 2], rgb: [bmp[i + 2], bmp[i + 1], bmp[i]] }
            }
          }
        } catch (e) { probe = { error: String((e && e.message) || e) } }
        return send(res, 200, { ok: true, ...out, probe })
      } catch (e) {
        return send(res, 500, { ok: false, error: String((e && e.message) || e) })
      }
    }
    if (p === '/debug/window-shot' && method === 'GET') {
      // 2026-11-21 修：旧实现为了拿 desktopCapturer 的窗口缩略图，先执行
      // win.show(); win.focus(); win.moveTop()，等于每取一张图就把窗口顶到最前、抢走键盘焦点
      // （鱼仔反馈「现在一直在干扰我打字」）。applyQuietMode 的 showInactive / setFocusable(false)
      // 也被这三行直接覆盖，所以静默启动根本挡不住。
      // 改用 windowShot()：内部走 webContents.capturePage()，窗口在屏幕外或未激活时同样出图，
      // 且全程不改 z-order / 焦点 / Dock。返回结构保持 { ok, name, base64 } 兼容旧脚本。
      const win = manager.win
      if (!win || win.isDestroyed()) return send(res, 500, { ok: false })
      try {
        const out = await windowShot(manager, driver, { compose: false })
        audit.log({ actor: 'debug', action: 'window-shot', detail: out.mode })
        return send(res, 200, { ok: true, name: win.getTitle(), base64: out.base64, mode: out.mode })
      } catch (e) {
        return send(res, 500, { ok: false, error: String((e && e.message) || e) })
      }
    }
    if (p === '/debug/ztest' && method === 'POST') {
      return send(res, 200, { ok: true, mode: 'webview', note: 'webview 架构下无原生视图层级' })
    }
    if (p === '/debug/focus') {
      // 2026-11-21 改：默认只读（返回 layout），不再无条件抢焦点。
      // 旧行为是任何调用都 show+focus+moveTop，是「自动化测试打断鱼仔打字」的另一条通路。
      // 确实需要把窗口提到前台时显式加 ?activate=1（或 POST body 不看，避免占用请求体）。
      const win = manager.win
      const activate = url.searchParams.get('activate') === '1' || url.searchParams.get('activate') === 'true'
      if (activate && win && !win.isDestroyed()) {
        win.show()
        win.focus()
        win.moveTop()
        await new Promise((r) => setTimeout(r, 400))
      }
      return send(res, 200, { ...manager.layoutDebug(), activated: !!activate })
    }
    if (p === '/debug/ui-mouse' && method === 'POST') {
      // 真实鼠标事件序列（长按拖动这类需要 isTrusted + 正确 buttons 的交互用它）
      const b = await readBody(req)
      const win = manager.win
      if (!win || win.isDestroyed()) return send(res, 500, { ok: false })
      const dbg = win.webContents.debugger
      if (!dbg.isAttached()) dbg.attach('1.3')
      const seq = Array.isArray(b.seq) ? b.seq : [b]
      const map = { down: 'mousePressed', up: 'mouseReleased', move: 'mouseMoved' }
      for (const step of seq) {
        const type = map[step.type] || 'mouseMoved'
        await dbg.sendCommand('Input.dispatchMouseEvent', {
          type,
          x: Math.round(step.x),
          y: Math.round(step.y),
          button: type === 'mouseMoved' ? 'none' : 'left',
          buttons: type === 'mousePressed' ? 1 : type === 'mouseReleased' ? 0 : (step.buttons ?? 1),
          clickCount: type === 'mouseMoved' ? 0 : 1,
        })
        await new Promise((r) => setTimeout(r, step.wait ?? 40))
      }
      return send(res, 200, { ok: true, steps: seq.length })
    }
    if (p === '/debug/ui-click' && method === 'POST') {
      const b = await readBody(req)
      const win = manager.win
      if (!win || win.isDestroyed()) return send(res, 500, { ok: false })
      const before = manager.snapshotState()
      const info = await win.webContents.executeJavaScript(
        `(() => {
          const nodes = document.querySelectorAll(${JSON.stringify(b.selector || '')})
          if (!nodes.length) return { found: 0 }
          const el = nodes[${Number(b.index || 0)}]
          if (!el) return { found: nodes.length }
          const r = el.getBoundingClientRect()
          el.click()
          return { found: nodes.length, text: (el.innerText || '').slice(0, 60), rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] }
        })()`
      )
      await new Promise((r) => setTimeout(r, 500))
      const after = manager.snapshotState()
      return send(res, 200, {
        ok: true, info,
        before: { activeId: before.activeId, activeTabId: before.containers[0] && before.containers[0].activeTabId },
        after: { activeId: after.activeId, activeTabId: after.containers[0] && after.containers[0].activeTabId },
      })
    }
    if (p === '/debug/window' && method === 'POST') {
      const b = await readBody(req)
      const win = manager.win
      if (win && !win.isDestroyed()) {
        if (b.action === 'maximize') win.maximize()
        if (b.action === 'unmaximize') win.unmaximize()
        if (b.action === 'setSize') win.setContentSize(Number(b.width), Number(b.height))
        await new Promise((r) => setTimeout(r, 600))
      }
      return send(res, 200, manager.layoutDebug())
    }
    // 清掉某个容器的 cookie（模拟"掉登录"，用来验证自动登录；不动 localStorage 等其他数据）
    if (p === '/debug/clear-cookies' && method === 'POST') {
      const b = await readBody(req)
      let cid = ''
      try { cid = resolveContainer(b.container) } catch (e) { return send(res, 400, { ok: false, error: e.message }) }
      const c = manager.get(cid)
      if (!c) return send(res, 404, { ok: false, error: 'container-not-found' })
      const { session } = await import('electron')
      const ses = session.fromPartition(c.partition)
      await ses.clearStorageData({ storages: ['cookies'] })
      return send(res, 200, { ok: true, container: c.name })
    }
    if (p === '/debug/reset-layout' && method === 'POST') {
      manager.resetLayout()
      return send(res, 200, manager.layoutDebug())
    }

    // ---------- 账号密码记忆（Agent 可查、可触发自动登录；永不返回密码明文） ----------
    if (p === '/credentials' && method === 'GET') {
      const list = manager.login ? manager.login.listAll() : []
      return send(res, 200, { ok: true, credentials: list })
    }
    if (p === '/credentials/remove' && method === 'POST') {
      const b = await readBody(req)
      const ok = manager.login ? manager.login.removeEntry(b.id) : false
      return send(res, 200, { ok, removed: b.id })
    }
    if (p === '/credentials/autologin' && method === 'POST') {
      const b = await readBody(req)
      let cid = ''
      try { cid = resolveContainer(b.container) } catch (e) { return send(res, 400, { ok: false, error: e.message }) }
      if (!manager.login) return send(res, 200, { ok: false, reason: 'login-not-ready' })
      const c = manager.get(cid)
      if (!c) return send(res, 400, { ok: false, error: 'container-not-found' })
      try { await manager.ensureTabReady(c.activeTabId) } catch {}
      const r = await manager.login.trigger(c.activeTabId)
      audit.log({ actor: 'agent', action: 'credential.autologin', container: cid, detail: r })
      return send(res, 200, { ok: true, result: r })
    }

    // 容器级登录信息（企业账号 / 个人账号 / 密码）：Agent 可代用户录入，永不回读密码
    {
      const m = p.match(/^\/containers\/([^/]+)\/credential$/)
      if (m) {
        const cid = resolveContainer(decodeURIComponent(m[1]))
        const c = manager.get(cid)
        if (!c) return send(res, 404, { ok: false, error: 'container-not-found' })
        if (method === 'GET') {
          const r = manager.login ? manager.login.containerCredential(cid) : { ok: false, entry: null }
          return send(res, 200, { ok: true, container: c.name, entry: r.entry, hasPassword: !!r.hasPassword })
        }
        const b = await readBody(req)
        if (method === 'POST') {
          if (!manager.login) return send(res, 200, { ok: false, reason: 'login-not-ready' })
          const r = manager.login.saveManual({
            containerId: cid,
            containerName: c.name,
            enterpriseAccount: b.enterpriseAccount || b.account || '',
            username: b.username || b.account || '',
            password: b.password || '',
            enterprise: b.enterprise || '',
          })
          audit.log({ actor: 'agent', action: 'credential.save', container: cid, detail: { ok: r.ok, user: b.username || b.account || '' } })
          return send(res, r.ok ? 200 : 400, r)
        }
        if (method === 'DELETE') {
          const r = manager.login ? manager.login.clearContainer(cid) : { ok: false }
          audit.log({ actor: 'agent', action: 'credential.clear', container: cid, detail: r })
          return send(res, 200, r)
        }
      }
    }

    if (p === '/scripts' && method === 'GET') {
      return send(res, 200, { ok: true, scripts: scripts.list() })
    }
    if (p === '/scripts' && method === 'POST') {
      const b = await readBody(req)
      if (!b.name || !Array.isArray(b.steps)) return send(res, 400, { ok: false, error: '需要 name 和 steps' })
      scripts.put({ name: b.name, title: b.title || b.name, steps: b.steps, params: b.params || [] })
      audit.log({ actor: 'agent', action: 'script.save', detail: { name: b.name, steps: b.steps.length } })
      return send(res, 200, { ok: true, script: scripts.get(b.name) })
    }
    if (p.startsWith('/scripts/') && method === 'DELETE') {
      const name = decodeURIComponent(p.slice('/scripts/'.length))
      return send(res, 200, { ok: scripts.remove(name) })
    }
    if (p === '/recent-ops' && method === 'GET') {
      return send(res, 200, { ok: true, ops: driver.recentOps(Number(url.searchParams.get('n') || 20)) })
    }

    if (p === '/annotate' && method === 'POST') {
      const b = await readBody(req)
      const buf = await readImage(b.image)
      if (!buf) return send(res, 400, { ok: false, error: '图片读不到：' + b.image })
      const sz = imageSize(buf)
      const anns = Array.isArray(b.annotations) ? b.annotations : []
      const outBuf = anns.length ? await annotate(buf, anns, { width: sz.w, height: sz.h, scale: 1 }) : buf
      const file = b.out || String(b.image).replace(/\.[^.\/]+$/, '') + '-annotated.png'
      fs.writeFileSync(file, outBuf)
      audit.log({ actor: 'agent', action: 'annotate', detail: { image: b.image, annotations: anns.length, out: file } })
      return send(res, 200, { ok: true, path: file, width: sz.w, height: sz.h, annotations: anns.length, bytes: outBuf.length })
    }

    if (p === '/audit' && method === 'GET') {
      return send(res, 200, { ok: true, entries: audit.tail(Number(url.searchParams.get('n') || 50)) })
    }

    let m = p.match(/^\/containers\/([^/]+)(?:\/(.+))?$/)
    if (m) {
      let id
      try { id = resolveContainer(decodeURIComponent(m[1])) }
      catch (e) { return send(res, 404, { ok: false, error: String(e && e.message) }) }
      const rest = m[2] || ''
      const c = manager.get(id)
      if (!c) return send(res, 404, { ok: false, error: `container not found: ${id}` })

      if (!rest && method === 'DELETE') {
        const force = url.searchParams.get('force') === '1'
        const r = manager.removeContainer(id, force ? { force: true } : {})
        if (r && r.ok === false) return send(res, 409, { ok: false, error: r.error, recent: r.recent })
        audit.log({ actor: 'agent', action: 'container.remove', container: id, detail: { trashed: r?.trashed || null } })
        return send(res, 200, { ok: true, trashed: r?.trashed || null })
      }
      if (rest === 'activate' && method === 'POST') {
        const b = await readBodySafe(req)
        // 默认静默：只记下“Agent 在关注这个容器”，不把用户正在看的容器切走。
        const foreground = b.foreground === true || !silentByDefault()
        const cAct = manager.get(id)
        if (foreground) {
          manager.activateContainer(id)
          if (cAct?.activeTabId) wakeTab(manager, cAct.activeTabId)
        }
        touchAgent(id, cAct?.activeTabId, 'switch_container')
        return send(res, 200, { ok: true, foreground })
      }
      if (rest === 'goto' && method === 'POST') {
        const b = await readBody(req)
        const hud = (b.hud && typeof b.hud === 'object') ? b.hud : null
        const r = await driver.goto(id, b.url, b.tab, b.timeoutMs || 30000, { hud })
        touchAgent(id, r?.tabId || b.tab || c.activeTabId, 'goto', b.url)
        audit.log({ actor: 'agent', action: 'goto', container: id, detail: b })
        return send(res, 200, { ok: true, ...r })
      }
      if (rest === 'snapshot' && method === 'GET') {
        const tab = url.searchParams.get('tab') || undefined
        const mode = url.searchParams.get('mode') || undefined
        const maxRaw = url.searchParams.get('max')
        const opts = { max: maxRaw == null ? 300 : Number(maxRaw) }
        if (mode) opts.mode = mode
        const data = await driver.snapshot(id, tab, opts)
        touchAgent(id, tab || c.activeTabId, 'snapshot', mode || 'dom')
        if (url.searchParams.get('format') === 'text') {
          return send(res, 200, driver.format(data, c, c.tabs.get(tab || c.activeTabId)))
        }
        return send(res, 200, { ok: true, ...data })
      }
      if (rest === 'text' && method === 'GET') {
        const tab = url.searchParams.get('tab') || undefined
        const maxChars = Number(url.searchParams.get('max') || url.searchParams.get('maxChars') || 12000)
        const data = await driver.text(id, tab, { maxChars })
        touchAgent(id, tab || c.activeTabId, 'text')
        audit.log({ actor: 'agent', action: 'page.text', container: id, detail: { tab, maxChars, chars: String(data?.text || '').length } })
        return send(res, 200, { ok: true, ...data })
      }
      if (rest === 'batch' && method === 'POST') {
        const b = await readBody(req)
        const t0 = Date.now()
        const r = await driver.batch(id, b.tab, b)
        touchAgent(id, b.tab || c.activeTabId, 'batch', `${Array.isArray(b.steps) ? b.steps.length : 0} steps`)
        audit.log({ actor: 'agent', action: 'batch', container: id, detail: { tab: b.tab, steps: Array.isArray(b.steps) ? b.steps.length : 0, ok: r?.ok }, ms: Date.now() - t0 })
        return send(res, 200, { ok: true, ...r })
      }
      if (rest === 'diagnostics') {
        const tab = url.searchParams.get('tab') || undefined
        if (method === 'GET') {
          const clear = ['1', 'true', 'yes'].includes(String(url.searchParams.get('clear') || ''))
          const r = await driver.diagnostics(id, tab, { clear })
          touchAgent(id, tab || c.activeTabId, 'diagnostics')
          return send(res, 200, { ok: true, ...r })
        }
        if (method === 'POST') {
          const b = await readBody(req)
          const qClear = ['1', 'true', 'yes'].includes(String(url.searchParams.get('clear') || ''))
          const clear = qClear || b.clear === true || ['1', 'true', 'yes'].includes(String(b.clear || ''))
          const r = await driver.diagnostics(id, b.tab || tab, {
            clear,
            dialogPolicy: b.dialogPolicy,
          })
          touchAgent(id, b.tab || tab || c.activeTabId, 'diagnostics', b.dialogPolicy || (clear ? 'clear' : ''))
          audit.log({ actor: 'agent', action: 'diagnostics', container: id, detail: { tab: b.tab || tab, clear, dialogPolicy: b.dialogPolicy || null } })
          return send(res, 200, { ok: true, ...r })
        }
      }
      if (rest === 'act' && method === 'POST') {
        const b = await readBody(req)
        const t0 = Date.now()
        let r
        // hud：调用方给的人可读提示 { title, value, next[] }，透传到页面浮层（不传则由页面自己从 DOM 反查字段名）
        const hud = (b.hud && typeof b.hud === 'object') ? b.hud : null
        if (b.action === 'click') r = await driver.click(id, b.ref, b.tab, { force: b.force, within: b.within, hud })
        else if (b.action === 'fill') r = await driver.fill(id, b.ref, b.text, b.tab, { insertText: b.insertText !== false, hud })
        else if (b.action === 'press') r = await driver.press(id, b.key, b.tab, { hud })
        else if (b.action === 'wait') r = await driver.waitFor(id, {
          text: b.text, selector: b.selector, url: b.url, ref: b.ref, timeoutMs: b.timeoutMs,
        }, b.tab, { hud })
        else if (b.action === 'hover') r = await driver.hover(id, b.ref, b.tab, { hud })
        else if (b.action === 'scroll') r = await driver.scroll(id, b.tab, {
          ref: b.ref, selector: b.selector, to: b.to, dx: b.dx, dy: b.dy, x: b.x, y: b.y, hud,
        })
        else if (b.action === 'select') r = await driver.select(id, b.ref, { value: b.value, label: b.label, hud }, b.tab)
        else if (b.action === 'upload') r = await driver.upload(id, b.ref, b.files, b.tab, { hud })
        else if (b.action === 'back' || b.action === 'forward' || b.action === 'reload') r = await driver.navigateHistory(id, b.tab, b.action, { hud })
        else if (b.action === 'text') r = await driver.text(id, b.tab, { maxChars: b.maxChars || b.max, hud })
        else return send(res, 400, { ok: false, error: 'unknown action' })
        touchAgent(id, b.tab || c.activeTabId, b.action || 'act', b.ref || b.text || b.key || b.selector || '')
        audit.log({ actor: 'agent', action: 'act.' + b.action, container: id, detail: b, ms: Date.now() - t0 })
        return send(res, 200, { ok: true, result: r })
      }
      if (rest === 'screenshot' && (method === 'GET' || method === 'POST')) {
        // GET 用 query，POST 用 JSON（标注一多 query 就放不下）
        const q = method === 'POST' ? await readBody(req) : null
        const g = (k) => (q && q[k] !== undefined && q[k] !== null ? q[k] : url.searchParams.get(k))
        const opts = {
          full: ['1', 'true', 'yes'].includes(String(g('full'))),
          selector: g('selector') || null,
          text: g('text') || null,
          clip: g('clip') || null,
          scale: g('scale') ? Number(g('scale')) : 1,
          padding: g('padding') != null ? Number(g('padding')) : 8,
          format: g('format') === 'jpeg' ? 'jpeg' : 'png',
          name: g('name') || undefined,
          save: String(g('save')) !== 'false',
          annotations: q && Array.isArray(q.annotations) ? q.annotations : undefined,
        }
        const shot = await driver.screenshot(id, g('tab') || undefined, opts)
        touchAgent(id, g('tab') || c.activeTabId, 'screenshot', opts.selector || '')
        audit.log({ actor: 'agent', action: 'screenshot', container: id, detail: { full: opts.full, selector: opts.selector, clip: opts.clip, annotations: shot.annotations } })
        if (q) {
          return send(res, 200, {
            ok: true, path: shot.path, width: shot.width, height: shot.height, bytes: shot.bytes,
            annotated: shot.annotated, annotations: shot.annotations, ms: shot.ms, timing: shot.timing,
            base64: q.base64 ? shot.buffer.toString('base64') : undefined,
          })
        }
        if (url.searchParams.get('format') === 'base64') {
          return send(res, 200, { ok: true, mime: 'image/png', path: shot.path, width: shot.width, height: shot.height, base64: shot.buffer.toString('base64') })
        }
        if (shot.path) res.setHeader('x-fxk-shot-path', encodeURIComponent(shot.path))
        return send(res, 200, shot.buffer)
      }
      if (rest === 'manual' && method === 'POST') {
        const b = await readBody(req)
        const r = await buildManual(driver, id, b)
        audit.log({ actor: 'agent', action: 'manual.build', container: id, detail: { title: b.title, format: r.format, steps: r.steps, images: r.images, path: r.path } })
        return send(res, 200, r)
      }
      if (rest === 'region' && method === 'POST') {
        const b = await readBody(req)
        const r = manager.setContainerRegion(id, b.region || '')
        audit.log({ actor: 'agent', action: 'container.region', container: id, detail: { region: r?.region || '' } })
        return send(res, 200, r)
      }
      if (rest === 'certificate') {
        if (method === 'GET') {
          return send(res, 200, { ok: true, configured: manager.hasCertificate(id), name: c.name })
        }
        if (method === 'POST') {
          const b = await readBody(req)
          if (b.reveal) {
            const cert = manager.getCertificate(id)
            if (!cert) return send(res, 404, { ok: false, error: '该容器未配置开发者证书' })
            audit.log({ actor: 'agent', action: 'certificate.reveal', container: id })
            return send(res, 200, { ok: true, certificate: cert })
          }
          manager.setCertificate(id, b.certificate || '')
          audit.log({ actor: 'agent', action: 'certificate.set', container: id, detail: { cleared: !b.certificate } })
          return send(res, 200, { ok: true, configured: manager.hasCertificate(id) })
        }
      }
      if (rest === 'run' && method === 'POST') {
        const b = await readBody(req)
        try {
          const results = await runScript({ driver, store: scripts, containerId: id, name: b.name, args: b.args || {} })
          touchAgent(id, c.activeTabId, 'run', b.name)
          audit.log({ actor: 'agent', action: 'script.run', container: id, detail: { name: b.name, steps: results.length } })
          return send(res, 200, { ok: true, results })
        } catch (e) {
          return send(res, 400, { ok: false, error: String(e.message || e) })
        }
      }
      if (rest === 'tabs') {
        if (method === 'POST') {
          const b = await readBody(req)
          // 经 HTTP 开的页签都是 Agent 开的：默认静默（后台打开，不切走用户当前的页面）。
          // 需要真的把界面切过去时显式传 foreground:true。
          const background = b.foreground !== true && silentByDefault()
          const t = manager.createTab(id, b.url, { background })
          let group = null
          // 默认全部归档到「Agent Auto」绿色组。显式传 group:""（空串 / null / false）表示不归组。
          const wanted = b.group === '' || b.group === null || b.group === false
            ? ''
            : String(b.group || AGENT_AUTO_GROUP)
          if (wanted) {
            const cc = manager.get(id)
            group = [...cc.groups.values()].find((x) => x.id === wanted || x.name === wanted) || null
            if (!group) group = manager.ensureAgentGroup(id, wanted)
            if (group) manager.moveTabToGroup(id, t.id, group.id)
          }
          driver.setAgentTab(id, t.id)
          if (!background) wakeTab(manager, t.id)
          touchAgent(id, t.id, 'new_tab')
          return send(res, 200, { ok: true, tab: manager.publicTab(manager.get(id).tabs.get(t.id)), group, background })
        }
        if (method === 'GET') {
          return send(res, 200, { ok: true, tabs: [...c.tabs.values()].map((t) => manager.publicTab(t)), activeTabId: c.activeTabId })
        }
      }
      if (rest === 'groups') {
        if (method === 'GET') {
          return send(res, 200, { ok: true, groups: [...c.groups.values()].map((g) => ({ ...g, tabs: [...c.tabs.values()].filter((t) => t.groupId === g.id).map((t) => t.id) })) })
        }
        if (method === 'POST') {
          const b = await readBody(req)
          const g = manager.createGroup(id, b.name || 'agent', b.tab, AGENT_GROUP_COLOR)
          audit.log({ actor: 'agent', action: 'group.create', container: id, detail: { name: b.name } })
          return send(res, 200, { ok: true, group: manager.get(id).groups.get(g.id) })
        }
      }
      const gm = rest.match(/^groups\/([^/]+)$/)
      if (gm) {
        const gidRaw = decodeURIComponent(gm[1])
        // 组 id 和组名都接受（CLI: fxkctl gclose <容器> [组名|组id]）
        const ccG = manager.get(id)
        const gg = ccG ? ([...ccG.groups.values()].find((x) => x.id === gidRaw || x.name === gidRaw) || null) : null
        if (!gg) return send(res, 404, { ok: false, error: `分组不存在: ${gidRaw}` })
        const gid = gg.id
        if (method === 'DELETE') {
          // 语义：默认「取消组合」——解散分组但保留页签；?closeTabs=1 才是「关闭分组」=连页签一起关
          const closeTabs = url.searchParams.get('closeTabs') === '1'
          manager.deleteGroup(id, gid, closeTabs)
          audit.log({ actor: 'agent', action: 'group.delete', container: id, detail: { groupId: gid, name: gg.name, closeTabs } })
          return send(res, 200, { ok: true, groupId: gid, name: gg.name, closeTabs })
        }
        if (method === 'POST') {
          const b = await readBody(req)
          manager.renameGroup(id, gid, b.name)
          return send(res, 200, { ok: true })
        }
      }
      const tgroup = rest.match(/^tabs\/([^/]+)\/group$/)
      if (tgroup && method === 'POST') {
        const b = await readBody(req)
        const tid = decodeURIComponent(tgroup[1])
        manager.moveTabToGroup(id, tid, b.groupId || null)
        return send(res, 200, { ok: true })
      }
      const tm = rest.match(/^tabs\/([^/]+)(?:\/(.+))?$/)
      if (tm) {
        const tabId = decodeURIComponent(tm[1])
        if (method === 'DELETE') { manager.closeTab(id, tabId); return send(res, 200, { ok: true }) }
        if (tm[2] === 'activate') {
          const b = await readBodySafe(req)
          const foreground = b.foreground === true || !silentByDefault()
          driver.setAgentTab(id, tabId)
          if (foreground) { manager.activateTab(id, tabId); wakeTab(manager, tabId) }
          touchAgent(id, tabId, 'switch_tab')
          return send(res, 200, { ok: true, foreground })
        }
      }
    }

    if (p === '/debug/reload' && method === 'POST') {
      const win = manager.win
      if (!win || win.isDestroyed()) return send(res, 500, { ok: false, error: 'no window' })
      win.webContents.reloadIgnoringCache()
      return send(res, 200, { ok: true, note: 'reloadIgnoringCache 已触发' })
    }
    if (p === '/debug/ui-class' && method === 'GET') {
      const win = manager.win
      if (!win || win.isDestroyed()) return send(res, 500, { ok: false })
      const out = await win.webContents.executeJavaScript(
        'JSON.stringify({ body: document.body.className, mask: document.getElementById("modalMask").className, maskDisplay: getComputedStyle(document.getElementById("modalMask")).display, views: [...document.querySelectorAll("webview")].map(w => ({ tab: w.dataset.tabId, cls: w.className, op: getComputedStyle(w).opacity })) })'
      )
      return send(res, 200, { ok: true, state: JSON.parse(out) })
    }
    if (p === '/debug/clickAt' && method === 'POST') {
      const b = await readBody(req)
      let cid = b.container
      try { cid = b.container ? resolveContainer(b.container) : manager.activeId }
      catch (e) { return send(res, 200, { ok: false, reason: String(e && e.message) }) }
      const c = manager.get(cid)
      // 传 tab 就能直接点后台页签：CDP 事件对停放的 webview 依然生效，不必先把界面切过去。
      const t = c && (b.tab ? c.tabs.get(b.tab) : c.tabs.get(c.activeTabId))
      if (!t) return send(res, 200, { ok: false, reason: 'tab not found' })
      // 后台唤醒懒加载的页签，避免调用方为了拿 webContents 先切前台
      await manager.ensureTabReady(t.id)
      const wcId = manager.webContentsIdOf(t.id)
      if (!wcId) return send(res, 200, { ok: false, reason: 'no webContents' })
      const { webContents } = await import('electron')
      manager.power?.wake(t.id)
      touchAgent(cid, t.id, 'click_at', `${Math.round(b.x)},${Math.round(b.y)}`)
      const wc = webContents.fromId(wcId)
      try {
        if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
        const x = Math.round(b.x), y = Math.round(b.y)
        // 点击前先确认坐标在视口内、且该点上真有元素。
        // 不校验的话坐标越界时 Chromium 会静默丢弃事件，接口仍返回 ok:true，调用方以为点成功了。
        let probe = null
        try {
          probe = await wc.executeJavaScript(
            '(function(){var w=window.innerWidth||0,h=window.innerHeight||0,x=' + x + ',y=' + y + ';' +
            'var out=x<0||y<0||x>w||y>h;' +
            'var el=out?null:document.elementFromPoint(x,y);' +
            'var cls=el?String(el.className||"").trim().split(/\\s+/).filter(Boolean).slice(0,2).join("."):"";' +
            'return {vw:w,vh:h,out:out,hit:el?el.tagName.toLowerCase()+(cls?"."+cls:""):null,' +
            'text:el?String(el.innerText||el.value||el.getAttribute("aria-label")||"").replace(/\\s+/g," ").trim().slice(0,60):null}})()'
          )
        } catch (e) { probe = null }
        if (probe && probe.out) {
          return send(res, 200, { ok: false, reason: 'out_of_viewport', at: { x, y },
            viewport: { w: probe.vw, h: probe.vh },
            hint: '坐标超出页面视口；先 scrollIntoView，或改用 /act {action:"click", ref} 按文本/选择器点击' })
        }
        if (probe && !probe.hit) {
          return send(res, 200, { ok: false, reason: 'no_element_at_point', at: { x, y },
            viewport: { w: probe.vw, h: probe.vh } })
        }
        await driver._cursor(cid, t.id, { x: x - 14, y: y - 14, w: 28, h: 28 }, probe?.text || probe?.hit || `${x},${y}`, 'click', null, b.hud || null)
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
        await new Promise((r) => setTimeout(r, 30))
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
        await new Promise((r) => setTimeout(r, 40))
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
        return send(res, 200, { ok: true, at: { x, y }, hit: probe ? probe.hit : null, text: probe ? probe.text : null })
      } catch (e) {
        return send(res, 200, { ok: false, reason: String(e && e.message) })
      }
    }
    if (p === '/debug/annotate' && method === 'POST') {
      const b = await readBody(req)
      const buf0 = await readImage(b.image)
      if (!buf0) return send(res, 400, { ok: false, error: 'image not found: ' + b.image })
      const sz = imageSize(buf0)
      const scale = b.scale || (sz.w > 2000 ? 2 : 1)
      const outBuf = await annotate(buf0, b.annotations || [], { width: sz.w, height: sz.h, scale })
      if (b.out) {
        fs.mkdirSync(path.dirname(b.out), { recursive: true })
        fs.writeFileSync(b.out, outBuf)
        return send(res, 200, { ok: true, path: b.out, width: sz.w, height: sz.h, scale })
      }
      return send(res, 200, { ok: true, base64: outBuf.toString('base64'), width: sz.w, height: sz.h, scale })
    }
    if (p === '/debug/eval' && method === 'POST') {
      const b = await readBody(req)
      let cid = b.container
      try { cid = b.container ? resolveContainer(b.container) : manager.activeId }
      catch (e) { return send(res, 200, { ok: false, reason: String(e.message) }) }
      const c = manager.get(cid)
      const t = c && (b.tab ? c.tabs.get(b.tab) : c.tabs.get(c.activeTabId))
      if (!t) return send(res, 200, { ok: false, reason: 'tab not found' })
      // 非活动容器的页签是懒加载的，webview 可能压根没建。
      // 这里先在后台把它唤醒（不切界面），调用方就不必为了拿到 webContents 而先 activate。
      await manager.ensureTabReady(t.id)
      const wcId = manager.webContentsIdOf(t.id)
      if (!wcId) return send(res, 200, { ok: false, reason: 'no webContents' })
      const { webContents } = await import('electron')
      manager.power?.wake(t.id)
      const wc = webContents.fromId(wcId)
      if (!wc) return send(res, 200, { ok: false, reason: 'wc gone' })
      try {
        await driver._cursor(cid, t.id, null, '执行页面脚本', 'eval', null, b.hud || null)
        const out = await wc.executeJavaScript(b.code || 'document.title', true)
        touchAgent(cid, t.id, 'eval', String(b.code || 'document.title'))
        return send(res, 200, { ok: true, out, url: wc.getURL(), loading: wc.isLoading() })
      } catch (e) {
        return send(res, 200, { ok: false, reason: String(e && e.message) })
      }
    }
    // 视图/窗口诊断（原生层截图不可用的替代手段）
    if (await handleDebugViews(req, res, { p, method, viewHost })) return
    if (p === '/mcp' && method === 'POST') {
      const body = await readBody(req)
      const reply = await handleMcp(body, { manager, driver, audit, scripts, silentByDefault, touchAgent })
      if (reply === null) return send(res, 202, '')
      return send(res, 200, reply)
    }

    return send(res, 404, { ok: false, error: 'not found' })
  }

  // 每个请求都带一个 Agent 身份往下传：容器/页签上的「接管中」动效按 Agent 分开记，
  // 两个 Agent 同时操作同一容器的两个页签时各自发光，不再互相顶掉（2026-11-11 鱼仔）。
  const route = (req, res) => runAs(actorOf(req), () => handleRoute(req, res))

  const server = http.createServer((req, res) => {
    route(req, res).catch((e) => {
      console.error('[gateway]', e)
      try { send(res, 500, { ok: false, error: String(e?.message || e) }) } catch {}
    })
  })

  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, `http://${HOST}`)
    if (url.pathname !== '/events' || !authed(req, url)) { socket.destroy(); return }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws)
      ws.send(JSON.stringify({ type: 'hello', state: manager.snapshotState() }))
      ws.on('close', () => sockets.delete(ws))
    })
  })

  function notify() {
    if (!sockets.size) return
    const payload = JSON.stringify({ type: 'state', state: manager.snapshotState() })
    for (const ws of sockets) if (ws.readyState === 1) ws.send(payload)
  }

  const port = await listenWithFallback(server, PREFERRED_PORT)
  fs.writeFileSync(infoFile, JSON.stringify({ port, token, pid: process.pid, startedAt: Date.now() }, null, 2))
  console.log(`[gateway] http://${HOST}:${port}`)

  return {
    port,
    token,
    host: HOST,
    notify,
    audit,
    /** 近期操作（智能体活动抽屉用）：默认最近 30 条，新的在后 */
    getRecentOps: (n = 30) => {
      const k = Math.max(1, Math.min(200, Math.round(Number(n)) || 30))
      try { return typeof audit.recent === 'function' ? audit.recent(k) : audit.tail(k) } catch { return [] }
    },
    isPaused: () => paused,
    setPaused: (v) => {
      paused = !!v
      manager.agentPaused = paused
      void driver.syncOverlayPause(paused)
      return paused
    },
    getInfo: () => ({ port, running: true, paused }),
  }
}

function listenWithFallback(server, startPort, tries = 20) {
  return new Promise((resolve, reject) => {
    let port = startPort
    let left = tries
    const attempt = () => {
      server.once('error', (err) => {
        if (err.code === 'EADDRINUSE' && left-- > 0) { port += 1; attempt() }
        else reject(err)
      })
      server.listen(port, HOST, () => resolve(port))
    }
    attempt()
  })
}

async function handleMcp(body, ctx) {
  const { manager, driver, audit, scripts, silentByDefault, touchAgent } = ctx
  const resolveContainer = makeResolver(manager)
  const { id, method, params } = body || {}
  const ok = (result) => ({ jsonrpc: '2.0', id, result })
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })
  const text = (t) => ok({ content: [{ type: 'text', text: t }] })

  if (method === 'notifications/initialized') return null
  if (method === 'initialize') {
    return ok({
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'strata-browser', version: app.getVersion() },
    })
  }
  if (method === 'ping') return ok({})
  if (method === 'tools/list') return ok({ tools: TOOLS })

  if (method === 'tools/call') {
    const name = params?.name
    const a = params?.arguments || {}
    try {
      if (a.container !== undefined) a.container = resolveContainer(a.container)
      if (a.container) {
        try { touchAgent?.(a.container, a.tab || null, 'mcp:' + name) } catch {}
      }
      const t0 = Date.now()
      let out
      switch (name) {
        case 'list_containers': {
          const list = manager.list()
          if (!list.length) { out = '当前没有任何容器。' ; break }
          out = list.map((c, i) => {
            const tabs = c.tabs.map((t) => `     ${t.id === c.activeTabId ? '▸' : ' '} [${t.id}] ${t.title || '(无标题)'}  ${t.url}`).join('\n')
            const pin = c.tabs.filter((t) => t.pinned).length
            return `${i + 1}. ${c.name}   [${c.id}]  ${c.state}  ${c.tabs.length} 个页签${pin ? ` (固定 ${pin})` : ''}\n${tabs}`
          }).join('\n')
          break
        }
        case 'snapshot': {
          const data = await driver.snapshot(a.container, a.tab, { max: a.max || 300, mode: a.mode || 'dom' })
          out = driver.format(data, manager.get(a.container), manager.get(a.container)?.tabs.get(a.tab || manager.get(a.container)?.activeTabId))
          break
        }
        case 'click': out = JSON.stringify(await driver.click(a.container, a.ref, a.tab, { force: a.force, within: a.within })); break
        case 'fill': out = JSON.stringify(await driver.fill(a.container, a.ref, a.text, a.tab, { insertText: a.insertText !== false })); break
        case 'press': out = JSON.stringify(await driver.press(a.container, a.key, a.tab)); break
        case 'goto': out = JSON.stringify(await driver.goto(a.container, a.url, a.tab)); break
        case 'wait_for': out = JSON.stringify(await driver.waitFor(a.container, {
          text: a.text, selector: a.selector, url: a.url, ref: a.ref, timeoutMs: a.timeoutMs || 20000,
        }, a.tab)); break
        case 'run_batch': {
          const r = await driver.batch(a.container, a.tab, {
            steps: Array.isArray(a.steps) ? a.steps : [],
            stopOnError: a.stopOnError,
            vars: a.vars,
          })
          out = JSON.stringify(r)
          break
        }
        case 'page_text': {
          const r = await driver.text(a.container, a.tab, { maxChars: a.maxChars || a.max || 12000 })
          out = String(r?.text ?? JSON.stringify(r))
          break
        }
        case 'hover': out = JSON.stringify(await driver.hover(a.container, a.ref, a.tab)); break
        case 'scroll': out = JSON.stringify(await driver.scroll(a.container, a.tab, {
          ref: a.ref, selector: a.selector, to: a.to, dx: a.dx, dy: a.dy, x: a.x, y: a.y,
        })); break
        case 'select_option': out = JSON.stringify(await driver.select(a.container, a.ref, { value: a.value, label: a.label }, a.tab)); break
        case 'upload_files': out = JSON.stringify(await driver.upload(a.container, a.ref, a.files, a.tab)); break
        case 'navigate_history': out = JSON.stringify(await driver.navigateHistory(a.container, a.tab, a.dir)); break
        case 'diagnostics': out = JSON.stringify(await driver.diagnostics(a.container, a.tab, {
          clear: a.clear === true, dialogPolicy: a.dialogPolicy,
        })); break
        case 'create_container': {
          const cNew = manager.createContainer({ name: a.name, url: a.url, region: a.region, ephemeral: a.ephemeral })
          out = JSON.stringify({ ok: true, container: { id: cNew.id, name: cNew.name, region: cNew.region || '', ephemeral: !!cNew.ephemeral } })
          break
        }
        case 'screenshot': {
          const shot = await driver.screenshot(a.container, a.tab, {
            full: !!a.full,
            selector: a.selector || null,
            text: a.text || null,
            clip: a.clip || null,
            scale: a.scale || 1,
            padding: a.padding,
            name: a.name || undefined,
            annotations: Array.isArray(a.annotations) ? a.annotations : undefined,
          })
          const meta = `${shot.width}x${shot.height} ${(shot.bytes / 1024).toFixed(1)}KB${shot.annotated ? ` 标注 ${shot.annotations} 处` : ''}`
          return ok({
            content: [
              { type: 'text', text: `screenshot ${a.container} ${meta}\n保存：${shot.path || '(未存盘)'}` },
              { type: 'image', data: shot.buffer.toString('base64'), mimeType: 'image/png' },
            ],
          })
        }
        case 'make_manual': {
          const r = await buildManual(driver, a.container, {
            title: a.title, subtitle: a.subtitle, summary: a.summary, format: a.format, out: a.out, steps: a.steps,
          })
          out = `已生成 ${r.format === 'pptx' ? 'PPT' : 'Word'} 手册：${r.path}\n${r.steps} 步 / ${r.images} 张图 / ${(r.bytes / 1024).toFixed(1)}KB / 用时 ${r.ms}ms`
          break
        }
        case 'list_scripts': {
          const list = scripts.list()
          out = list.length
            ? list.map((s, i) => `${i + 1}. ${s.name}  (${s.steps} 步)${s.runs ? `  跑过 ${s.runs} 次` : ''}`).join('\n')
            : '还没有保存任何剧本。'
          break
        }
        case 'run_script': {
          const results = await runScript({ driver, store: scripts, containerId: a.container, name: a.name, args: a.args || {} })
          out = results.map((r) => `${r.step}. ${r.op} ${r.target} → ${r.ok ? 'ok' : 'FAILED'}`).join('\n')
          break
        }
        case 'save_script': {
          const n = a.count || 10
          const ops = driver.recentOps(n)
          if (!ops.length) { out = '最近没有可保存的操作'; break }
          const script = scriptFromOps(a.name, ops)
          scripts.put(script)
          out = `已保存剧本「${a.name}」，共 ${script.steps.length} 步：\n` +
            script.steps.map((s, i) => `${i + 1}. ${s.op} ${s.target}${s.value ? ' = ' + s.value : ''}`).join('\n')
          break
        }
        case 'recent_ops': {
          const ops = driver.recentOps(a.count || 20)
          out = ops.length
            ? ops.map((o, i) => `${i + 1}. ${o.op} ${o.target}${o.value !== undefined ? ' = ' + o.value : ''}`).join('\n')
            : '没有记录'
          break
        }
        case 'new_tab': {
          const grp = a.group === undefined ? AGENT_AUTO_GROUP : a.group
          // 默认静默：不切换界面，只在后台把 webview 建起来（ensureTabReady 会处理）
          const background = a.foreground !== true && silentByDefault()
          const t = manager.createTab(a.container, a.url, { background })
          let g2 = null
          if (grp !== '' && grp !== null) {
            g2 = manager.ensureAgentGroup(a.container, String(grp))
            if (g2) manager.moveTabToGroup(a.container, t.id, g2.id)
          }
          driver.setAgentTab(a.container, t.id)
          if (!background) wakeTab(manager, t.id)
          out = JSON.stringify({ ...t, group: g2 ? { id: g2.id, name: g2.name } : null, background })
          break
        }
        case 'list_groups': {
          const gc = manager.get(a.container)
          out = JSON.stringify([...gc.groups.values()].map((x) => ({
            id: x.id, name: x.name, color: x.color, collapsed: x.collapsed,
            tabs: [...gc.tabs.values()].filter((t) => t.groupId === x.id).map((t) => ({ id: t.id, title: t.title, url: t.url })),
          })))
          break
        }
        case 'close_group': {
          const cc2 = manager.get(a.container)
          const want = a.group === undefined ? AGENT_AUTO_GROUP : String(a.group)
          const gg = [...cc2.groups.values()].find((x) => x.id === want || x.name === want)
          if (!gg) throw new Error(`分组不存在: ${want}`)
          manager.deleteGroup(a.container, gg.id, !a.keepTabs)
          out = JSON.stringify({ ok: true, closed: gg.id, name: gg.name, keepTabs: !!a.keepTabs })
          break
        }
        case 'switch_tab': {
          if (a.foreground === true || !silentByDefault()) { manager.activateTab(a.container, a.tab); wakeTab(manager, a.tab) }
          driver.setAgentTab(a.container, a.tab)
          out = JSON.stringify({ ok: true, tab: a.tab, foreground: a.foreground === true })
          break
        }
        default: return fail(-32601, `unknown tool: ${name}`)
      }
      audit.log({ actor: 'mcp', action: name, container: a.container, detail: a, ms: Date.now() - t0 })
      return text(out)
    } catch (e) {
      audit.log({ actor: 'mcp', action: name, container: a.container, error: String(e?.message || e) })
      return ok({ content: [{ type: 'text', text: `ERROR: ${e?.message || e}` }], isError: true })
    }
  }
  return fail(-32601, `method not found: ${method}`)
}
