/**
 * 页签 ↔ webContents 映射与页签级视图状态（缩放、客户端证书）。
 * 从 ContainerManager 原型上拆出来（Object.assign 注入），通过 this.tabWc / this.items / this.save() 等访问实例。
 */
import { webContents } from 'electron'
import { encStr, decStr } from './encoding.js'

export const webviewRegistry = {
  registerWebview(tabId, wcId) {
    this.tabWc.set(tabId, wcId)
    this._watchUserInput(tabId, wcId)
  },
  /**
   * 页签里出现键盘输入（敲字 / 粘贴的按键）就标记 dirty —— 说明这里可能有没提交的表单、
   * 没保存的代码。渲染层回收视图时用这个标记做「智能保活」，避免把现场直接销毁。
   * 同一 guest 只挂一次；标记本身有 1.5s 节流，连打不会反复落盘。
   */
  _watchUserInput(tabId, wcId) {
    if (!this._dirtySeen) { this._dirtySeen = new Set(); this._dirtyAt = new Map() }
    if (this._dirtySeen.has(wcId)) return
    let wc = null
    try { wc = webContents.fromId(wcId) } catch {}
    if (!wc || wc.isDestroyed()) return
    this._dirtySeen.add(wcId)
    const mark = () => {
      const now = Date.now()
      if (now - (this._dirtyAt.get(tabId) || 0) < 1500) return
      const t = this.findTab(tabId)?.tab
      if (!t || t.dirty) return
      this._dirtyAt.set(tabId, now)
      t.dirty = true
      this.save()
      this.touch()
    }
    try {
      wc.on('before-input-event', (_e, input) => {
        if (input && input.type === 'keyDown' && !input.isAutoRepeat) mark()
      })
      wc.once('destroyed', () => { try { this._dirtySeen.delete(wcId) } catch {} })
    } catch {}
  },
  webContentsIdOf(tabId) {
    return this.tabWc.get(tabId) ?? null
  },
  /** 反查：某个 webContents id 属于哪个页签（preload 上报时用来归属容器） */
  tabIdOfWebContents(wcId) {
    for (const [tabId, id] of this.tabWc) if (id === wcId) return tabId
    return null
  },
  /**
   * 保证某个页签的 <webview> 存在并且已注册。
   * 为了省内存，非当前容器/被回收的页签是没有 webview 的（懒加载），
   * 这里让渲染层临时把它建出来，再等它的 webContents 就绪。
   */
  async ensureTabReady(tabId, timeoutMs = 10000) {
    const t0 = Date.now()
    const alive = () => {
      const id = this.webContentsIdOf(tabId)
      if (!id) return false
      const wc = webContents.fromId(id)
      return !!wc && !wc.isDestroyed()
    }
    if (alive()) return true
    const found = this.findTab(tabId)
    if (!found) return false
    this.win?.webContents.send('fxk:ensure-view', {
      containerId: found.container.id,
      tabId,
      partition: found.container.partition,
      url: found.tab.url || 'about:blank',
      zoom: found.tab.zoom || null,
    })
    while (Date.now() - t0 < timeoutMs) {
      if (alive()) break
      await new Promise((r) => setTimeout(r, 100))
    }
    if (!alive()) return false
    // 刚建出来的 webview 还在加载，等它加载完再交给调用方，避免拿到半截 DOM
    const wc = webContents.fromId(this.webContentsIdOf(tabId))
    if (wc && wc.isLoading()) {
      await new Promise((resolve) => {
        let done = false
        const finish = () => { if (!done) { done = true; resolve() } }
        try {
          wc.once('did-finish-load', finish)
          wc.once('did-fail-load', finish)
        } catch {}
        setTimeout(finish, 12000)
      })
    }
    // 诊断用：这个页签第一次被操作时要现场建进程 + 加载整页，耗时都记进 app.log
    const spent = Date.now() - t0
    if (spent > 300) console.log('[warm] ' + tabId + ' 现场建视图 ' + spent + 'ms（未被预热命中）')
    return true
  },
  /**
   * wcId 给了就只删「还是自己这一份」的映射：容器被拖进独立窗口时，
   * 旧窗口的回收晚于新窗口的注册，无脑删会把新窗口的 webContents 弄丢。
   */
  forgetWebview(tabId, wcId) {
    if (wcId == null || this.tabWc.get(tabId) === wcId) this.tabWc.delete(tabId)
  },
  /** 页面缩放按页签记忆（Cmd +/- 的结果下次打开还在） */
  setTabZoom(tabId, factor) {
    const found = this.findTab(tabId)
    if (!found) return null
    const z = Math.min(3, Math.max(0.3, Math.round(Number(factor || 1) * 100) / 100))
    found.tab.zoom = z
    // 连按快捷键会连着写盘，这里防抖 250ms
    clearTimeout(this._zoomSaveTimer)
    this._zoomSaveTimer = setTimeout(() => { try { this.save() } catch {} }, 250)
    return z
  },
  tabZoom(tabId) {
    const found = this.findTab(tabId)
    return found ? (found.tab.zoom || 1) : 1
  },
  setCertificate(id, certificate) {
    const c = this.items.get(id)
    if (!c) return false
    c.certificateEnc = certificate ? encStr(String(certificate).trim()) : ''
    this.save(); this.touch()
    return true
  },
  getCertificate(id) {
    const c = this.items.get(id)
    return c ? decStr(c.certificateEnc) : ''
  },
  hasCertificate(id) {
    const c = this.items.get(id)
    return !!(c && c.certificateEnc)
  },
}
