import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { webContents } from 'electron'
import { CredentialStore, sameHost } from './credentials.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const AUTOLOGIN_JS = fs.readFileSync(path.join(__dirname, 'inject/autologin.js'), 'utf8')
const PICK_ACCOUNT_JS = fs.readFileSync(path.join(__dirname, 'inject/pick-account.js'), 'utf8')
// 「点击已保存账号」只填不提交的脚本（2026-11-07）
const FILL_CRED_JS = fs.readFileSync(path.join(__dirname, 'inject/fill-cred.js'), 'utf8')

const PROMPT_TTL = 5 * 60 * 1000      // 提示气泡 5 分钟没点就作废（密码只在主进程内存里）
const FXK_HOST_RE = /(^|\.)fxiaoke\.com$/i
const AUTOLOGIN_MAX_TRIES = 4 // 其中 no-password-field 也计入次数，靠等待让 SPA 渲染完
const FORM_WAIT_MS = 1500          // 切 tab / 等渲染最多重来 3 次

const hostOf = (u) => { try { return new URL(u).host } catch { return '' } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 账号密码记忆 + 纷享自动登录。
 *
 * 分工：
 *  - preload（login-capture.cjs）负责"看到登录表单被提交了"，把值报上来；
 *  - 这里负责"要不要提示保存 / 要不要更新"，以及自动登录编排；
 *  - 明文密码只在本次进程内存（pending）里停留，用户点保存才过 safeStorage 落盘。
 */
export class LoginManager {
  constructor({ dir, manager, send, log } = {}) {
    this.store = new CredentialStore(dir)
    this.manager = manager
    this.send = send || (() => {})
    this.log = log || console.log
    this.pending = new Map()   // token -> { payload, existingId, at }
    this.seq = 0
    this.dismissed = new Map() // 用户选了「不保存」的组合 -> 该时刻；只在 PROMPT_TTL 内不再打扰，过期后允许重新询问
    this.autoState = new Map() // tabId -> { url, at, done }
  }

  // ---------------- 捕获与提示 ----------------
  settings() {
    try { return this.manager?.readSettings?.() || {} } catch { return {} }
  }

  handleCapture(payload) {
    try {
      const s = this.settings()
      if (s.rememberPasswords === false) return { ok: true, skipped: 'disabled' }
      const host = String(payload?.host || '')
      const username = String(payload?.username || '').trim()
      const password = String(payload?.password || '')
      const mode = String(payload?.mode || 'phone')
      const account = String(payload?.account || '').trim()
      if (!host || !username || !password) return { ok: false, reason: 'incomplete' }
      if (this.store.isBlocked(host)) return { ok: true, skipped: 'blocked' }

      const existing = this.store.match({ host, mode, account, username })
      if (existing && this.store.password(existing) === password) {
        this.store.touch(existing.id)
        return { ok: true, skipped: 'unchanged', id: existing.id }
      }

      const key = [host, mode, account, username].join('|')
      const dismissedAt = this.dismissed.get(key) || 0
      if (dismissedAt && Date.now() - dismissedAt < PROMPT_TTL) return { ok: true, skipped: 'dismissed' }

      // 同一表单多次上报（点击 + pagehide）只留最新一条
      for (const [t, p] of this.pending) {
        if (p.payload.host === host && p.payload.username === username) this.pending.delete(t)
      }
      const token = 'p' + (++this.seq) + '_' + Date.now().toString(36)
      const found = this.manager?.findTab ? this.manager.findTab(payload.tabId) : null
      const payloadOut = {
        token,
        type: existing ? 'update' : 'save',
        host,
        mode,
        account,
        username,
        url: String(payload.url || ''),
        pageTitle: String(payload.pageTitle || ''),
        containerId: found?.container?.id || payload.containerId || '',
        containerName: found?.container?.name || '',
      }
      this.pending.set(token, {
        at: Date.now(),
        existingId: existing?.id || null,
        payload: { ...payload, host, username, password, mode, account },
        containerId: payloadOut.containerId,
        containerName: payloadOut.containerName,
      })
      this.send('fxk:cred:prompt', payloadOut)
      this.log('[cred] prompt ' + payloadOut.type + ' ' + host + ' ' + username)
      return { ok: true, prompt: payloadOut.type }
    } catch (e) {
      this.log('[cred] capture failed ' + (e && e.message))
      return { ok: false, reason: 'error' }
    }
  }

  /** 用户在气泡上点了按钮 */
  resolve(token, action) {
    const p = this.pending.get(token)
    if (!p) return { ok: false, reason: 'expired' }
    this.pending.delete(token)
    const { payload } = p
    const key = [payload.host, payload.mode, payload.account, payload.username].join('|')

    if (action === 'save') {
      if (p.existingId) {
        const e = this.store.updatePassword(p.existingId, payload.password)
        this.log('[cred] updated ' + payload.host + ' ' + payload.username)
        return { ok: true, action: 'updated', entry: e }
      }
      const e = this.store.save({
        host: payload.host,
        origin: payload.origin,
        mode: payload.mode,
        account: payload.account,
        username: payload.username,
        password: payload.password,
        containerId: p.containerId,
        containerName: p.containerName,
      })
      this.log('[cred] saved ' + payload.host + ' ' + payload.username)
      return { ok: true, action: 'saved', entry: e }
    }
    if (action === 'never') {
      this.store.block(payload.host)
      this.log('[cred] blocked ' + payload.host)
      return { ok: true, action: 'blocked' }
    }
    this.dismissed.set(key, Date.now())
    return { ok: true, action: 'dismissed' }
  }

  listAll(query = {}, opts = {}) { return this.store.list(query, opts) }
  removeEntry(id) { return this.store.remove(id) }
  /** 面板里「账号密码可见」：取明文密码，仅渲染层面板用 */
  reveal(id) { return this.store.reveal(id) }
  /** 面板里改账号/密码/账套：密码空 = 不修改 */
  updateEntry(id, patch) { return this.store.update(id, patch || {}) }
  setEnterprise(id, name) { return this.store.setEnterprise(id, name) }
  /** 供 Agent / CLI 查询某个容器记住了哪个纷享账号（不含密码） */
  forContainer(containerId) {
    return this.store.list({ containerId, fxiaoke: true })
  }

  // ---------------- 手动录入（容器设置里填写） ----------------
  /**
   * 读取某个容器记住的登录信息（带明文密码）。
   * 容器右键「登录账号…」用它回填表单 —— 2026-11-12 鱼仔要求弹窗里直接显示保存的密码，
   * 不再显示 ****，所以这里把明文一起下发（只在主进程 → 本窗口渲染层之间走）。
   */
  containerCredential(containerId) {
    const list = this.store.list({ containerId, fxiaoke: true })
    const e = list[0] || null
    if (!e) return { ok: true, entry: null }
    const plain = e.hasPassword ? (this.store.reveal(e.id) || '') : ''
    return { ok: true, entry: { ...e, password: plain }, hasPassword: !!e.hasPassword }
  }

  /**
   * 手动保存：企业账号 / 个人账号 / 密码（+ 可选：登录后自动选择的企业名称）。
   * 填了企业账号就按「企业账号 + 个人账号 + 密码」登录，否则按手机号/邮箱登录。
   */
  saveManual({ containerId, containerName, enterpriseAccount, username, password, enterprise, host: rawHost, mode: rawMode }) {
    const acc = String(enterpriseAccount || '').trim()
    const user = String(username || '').trim()
    if (!user) return { ok: false, error: '请填写个人账号（手机号/邮箱/用户名）' }
    // host 缺省仍是纷享（容器右键「登录账号…」的原语义）；显式给 host 则记到该站点
    const isFxk = !rawHost || /(^|\.)fxiaoke\.com(:\d+)?$/i.test(String(rawHost).trim())
    let pw = String(password || '')
    if (!pw) {
      // 表单里密码留空 = 不修改原密码（回填时不回显明文）
      const raw = this.store.rawForContainer(containerId)
      pw = raw ? this.store.password(raw) : ''
      if (!pw) return { ok: false, error: '请填写密码' }
    }
    const site = String(rawHost || '').trim()
    const host = isFxk ? 'www.fxiaoke.com' : site
    const mode = isFxk ? (acc ? 'enterprise' : 'phone') : (rawMode === 'enterprise' ? 'enterprise' : 'generic')
    const entry = this.store.saveManual({
      host,
      origin: isFxk ? 'https://www.fxiaoke.com' : 'http://' + site,
      mode,
      account: acc,
      username: user,
      password: pw,
      containerId,
      containerName,
      enterprise: String(enterprise || '').trim(),
    })
    this.log('[cred] manual save ' + containerName + ' mode=' + mode + ' account=' + (acc || '-') + ' user=' + user)
    return { ok: true, entry }
  }

  /** 清除某个容器记住的登录信息 */
  clearContainer(containerId) {
    const n = this.store.clearForContainer(containerId)
    this.log('[cred] clear container ' + containerId + ' removed=' + n)
    return { ok: true, removed: n }
  }

  // ---------------- 自动登录 ----------------
  async maybeAutoLogin(tabId, opts = {}) {
    const s = this.settings()
    if (s.autoLogin === false) return { ok: false, reason: 'disabled' }
    const found = this.manager?.findTab?.(tabId)
    if (!found) return { ok: false, reason: 'no-tab' }
    const wc = this.wcOf(tabId)
    if (!wc) return { ok: false, reason: 'no-wc' }
    let url = opts.url || ''
    if (!url) { try { url = wc.getURL() } catch {} }
    const host = hostOf(url)
    // 2026-11-07 鱼仔：「密码乱填」修复 —— 自动填充只留给纷享（fx）容器。
    //   纷享：本容器专属凭据 + 填完自动提交（strict：一个容器就是一个账号身份，不能借别人的密码）。
    //   其它站点：任何情况下都不自动填（旧逻辑按 host 匹配 + 借用别的容器的密码，导致乱填），
    //   改为用户点击账号/密码框时弹出「已保存的账号」建议下拉（见 suggest / preload 的 showSuggest）。
    const isFxk = FXK_HOST_RE.test(host)
    if (!isFxk) return { ok: false, reason: 'not-fxk' }

    const entry = this.store.pickForAutoLogin({ containerId: found.container.id, host, strict: true })
    if (!entry) return { ok: false, reason: 'no-credential' }
    const password = this.store.password(entry)
    if (!password) return { ok: false, reason: 'no-password' }

    // 只在登录类页面上尝试，登录成功后的业务页面不再触发；
    // 例外：页面里冒出登录框时由 preload 通知（opts.ignorePath），此时 URL 可能是业务页
    if (!opts.ignorePath) {
      const loginish = /login|signin|sign-in|logon|auth|passport|sso|登\s*录|登\s*入/i
      if (!loginish.test(url)) return { ok: false, reason: 'not-login-page' }
    }

    const prev = this.autoState.get(tabId)
    if (prev && prev.url === url && Date.now() - prev.at < 20000) return { ok: false, reason: 'just-tried' }
    this.autoState.set(tabId, { url, at: Date.now() })

    return this.runAutoLogin({ tabId, wc, entry, password, containerId: found.container.id, submit: isFxk, fxk: isFxk })
  }

  wcOf(tabId) {
    const id = this.manager?.webContentsIdOf?.(tabId)
    if (!id) return null
    const wc = webContents.fromId(id)
    return wc && !wc.isDestroyed() ? wc : null
  }

  /** 真正的填表 + 提交，可被 UI/CLI 手动触发 */
  async runAutoLogin({ tabId, wc, entry, password, containerId, submit = true, fxk = submit }) {
    const started = Date.now()
    const logins = []
    for (let attempt = 1; attempt <= AUTOLOGIN_MAX_TRIES; attempt++) {
      const script = AUTOLOGIN_JS.replace(
        '__FXK_CRED__',
        JSON.stringify({
          mode: entry.mode || 'phone',
          account: entry.account || '',
          username: entry.username || '',
          password,
          submit: submit !== false,
        })
      )
      let res = null
      try {
        const out = await wc.executeJavaScript(script, true)
        res = typeof out === 'string' ? JSON.parse(out) : out
      } catch (e) {
        this.log('[autologin] eval failed ' + (e && e.message))
        return { ok: false, reason: 'eval-failed', error: String(e && e.message) }
      }
      logins.push(res)
      if (res && res.ok) break
      if (res && res.retry && attempt < AUTOLOGIN_MAX_TRIES) { await sleep(700); continue }
      if (res && res.reason === 'captcha') {
        this.log('[autologin] captcha required on ' + (entry.host || ''))
        this.send('fxk:cred:auto', { stage: 'captcha', host: entry.host, username: entry.username, containerId })
        return { ok: false, reason: 'captcha', steps: res.steps || [] }
      }
      if (res && res.reason === 'no-password-field') {
        // 纷享登录页是 Vue SPA：did-finish-load 时表单常常还没渲染出来，先等再试
        if (attempt < AUTOLOGIN_MAX_TRIES) { await sleep(FORM_WAIT_MS); continue }
        this.log('[autologin] no login form on ' + (entry.host || '') + ' (tried ' + AUTOLOGIN_MAX_TRIES + 'x)')
        return { ok: false, reason: 'no-login-form' }
      }
      break
    }
    const last = logins[logins.length - 1] || {}
    if (!last.ok) return { ok: false, reason: last.reason || 'fill-failed', steps: logins }

    this.store.touch(entry.id)
    this.log('[autologin] filled ' + entry.host + ' ' + entry.username + ' steps=' + JSON.stringify(last.steps) + (submit === false ? ' (只填不提交)' : ''))
    this.send('fxk:cred:auto', { stage: submit === false ? 'filled' : 'submitted', host: entry.host, username: entry.username, containerId })

    if (submit === false) return { ok: true, steps: last.steps, filledOnly: true, ms: Date.now() - started }
    // 提交后 3.5 秒看一眼：纷享有时是"提交之后"才要求图形验证码，这时要提示人工介入
    void this.watchCaptcha({ wc, entry, containerId })
    // 登录后可能要选企业/账套：3 秒后尝试，按记住的账套名命中，没有就选第一个并记下来
    if (fxk) void this.pickAccountAfterLogin({ tabId, entry, containerId, delay: 3000 })
    return { ok: true, steps: last.steps, ms: Date.now() - started }
  }

  /** 提交后检测是否弹出图形验证码（这类只能人工输入） */
  async watchCaptcha({ wc, entry, containerId }) {
    await sleep(3500)
    try {
      const need = await wc.executeJavaScript(
        '(function(){var ins=[].slice.call(document.querySelectorAll("input")).filter(function(i){var r=i.getBoundingClientRect();return r.width>2&&r.height>2&&/验证码/.test(i.placeholder||"")});return ins.length&&!String(ins[0].value||"").trim()?"1":"0"})()',
        true
      )
      if (String(need) === '1') {
        this.log('[autologin] captcha required after submit ' + (entry.host || ''))
        this.send('fxk:cred:auto', { stage: 'captcha', host: entry.host, username: entry.username, containerId })
      }
    } catch (e) { /* 页面已跳走就算了 */ }
  }

  async pickAccountAfterLogin({ tabId, entry, containerId, delay = 3000, tries = 3 }) {
    await sleep(delay)
    const wc = this.wcOf(tabId)
    if (!wc) return null
    for (let i = 0; i < tries; i++) {
      let res = null
      try {
        const out = await wc.executeJavaScript(PICK_ACCOUNT_JS.replace('__FXK_WANT__', JSON.stringify(entry.enterprise || '')), true)
        res = typeof out === 'string' ? JSON.parse(out) : out
      } catch { return null }
      if (res && res.ok) {
        const name = String(res.picked || '')
        if (name) {
          this.store.setEnterprise(entry.id, name)
          this.log('[autologin] picked account "' + name + '" (candidates=' + JSON.stringify(res.candidates) + ')')
          this.send('fxk:cred:auto', { stage: 'account', host: entry.host, account: name, containerId })
        }
        return res
      }
      if (res && res.reason === 'no-account-list') { await sleep(2500); continue }
      return res
    }
    return null
  }

  // ---------------- 点击输入框弹出「已保存的账号」建议 ----------------
  /**
   * preload 在用户点击账号/密码框时调用：返回本容器在该站点保存的账号（脱敏，不含密码）。
   * 2026-11-07 鱼仔：非纷享站点不再自动填，改成 Edge 式建议下拉。
   */
  suggest({ url = '', containerId = '' } = {}) {
    const s = this.settings()
    if (s.rememberPasswords === false) return { ok: true, items: [], reason: 'disabled' }
    if (s.loginSuggest === false) return { ok: true, items: [], reason: 'suggest-disabled' }
    const host = hostOf(url)
    if (!host || !containerId) return { ok: true, items: [] }
    const items = this.store.candidatesFor({ host, containerId }).map((e) => ({
      id: e.id,
      username: e.username || '',
      account: e.account || '',
      enterprise: e.enterprise || '',
      mode: e.mode || 'phone',
      updatedAt: e.updatedAt || 0,
    }))
    return { ok: true, host, fxk: FXK_HOST_RE.test(host), items }
  }

  /**
   * 用户点了建议项：只填账号密码，**不提交**（Edge 也是填完让用户自己按登录）。
   * 校验三件事：本容器、同站点、条目有密码 —— 任何一条不满足就拒绝，防止被页面脚本诱导填写。
   */
  async fillSuggestion({ tabId, entryId }) {
    const found = this.manager?.findTab?.(tabId)
    if (!found) return { ok: false, reason: 'no-tab' }
    const wc = this.wcOf(tabId)
    if (!wc) return { ok: false, reason: 'no-wc' }
    const entry = this.store.rawById(entryId)
    if (!entry) return { ok: false, reason: 'no-entry' }
    if (entry.containerId !== found.container.id) return { ok: false, reason: 'cross-container' }
    let url = ''
    try { url = wc.getURL() || '' } catch {}
    if (!sameHost(entry.host, hostOf(url))) return { ok: false, reason: 'host-mismatch' }
    const password = this.store.password(entry)
    if (!password) return { ok: false, reason: 'no-password' }

    const script = FILL_CRED_JS.replace('__FXK_CRED__', JSON.stringify({
      mode: entry.mode || 'phone',
      account: entry.account || '',
      username: entry.username || '',
      password,
    }))
    let res = null
    try {
      const out = await wc.executeJavaScript(script, true)
      res = typeof out === 'string' ? JSON.parse(out) : out
    } catch (e) {
      this.log('[cred] suggest fill failed ' + (e && e.message))
      return { ok: false, reason: 'eval-failed', error: String(e && e.message) }
    }
    if (!res || !res.ok) return { ok: false, reason: (res && res.reason) || 'fill-failed', steps: res && res.steps }
    this.store.touch(entry.id)
    this.log('[cred] suggest filled ' + entry.host + ' ' + entry.username + ' steps=' + JSON.stringify(res.steps))
    return { ok: true, steps: res.steps, host: entry.host, username: entry.username }
  }

  /** 手动：给某个页签立刻跑一次自动登录（设置面板 / CLI 用） */
  async trigger(tabId) {
    const found = this.manager?.findTab?.(tabId)
    if (!found) return { ok: false, reason: 'no-tab' }
    const wc = this.wcOf(tabId)
    if (!wc) return { ok: false, reason: 'no-wc' }
    let url = ''
    try { url = wc.getURL() } catch {}
    const host = hostOf(url)
    const entry = this.store.pickForAutoLogin({ containerId: found.container.id, host, strict: true })
    if (!entry) return { ok: false, reason: 'no-credential' }
    const password = this.store.password(entry)
    if (!password) return { ok: false, reason: 'no-password' }
    return this.runAutoLogin({ tabId, wc, entry, password, containerId: found.container.id })
  }

  cleanup() {
    const now = Date.now()
    for (const [t, p] of this.pending) if (now - p.at > PROMPT_TTL) this.pending.delete(t)
    this.store.entries = this.store.entries.filter(Boolean)
  }
}

export const isFxiaokeHost = (h) => FXK_HOST_RE.test(String(h || ''))
