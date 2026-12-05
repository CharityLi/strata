import fs from 'node:fs'
import path from 'node:path'
import { safeStorage } from 'electron'
import { seal, open as openLocal, isLocal } from './local-crypto.js'

// 账号密码库：明文密码只存在于主进程内存，落盘用本地 AES-256-GCM（local-crypto.js，密钥在 userData/device.key）。
// 2026-11-05 鱼仔要求：不再走 macOS 钥匙串（safeStorage），否则每次重建 app 都要输登录密码授权。
// 一个"条目"= 站点 + 登录方式 + （企业账号）+ 用户名，所以同一站点可以并存多个账号。
const SCHEMA = 1

const nid = (p) => p + '_' + Math.random().toString(16).slice(2, 10)

/** 站点归一：小写、去端口、去 www —— 内网自建站点常换 IP/别名/端口 */
export const normHost = (h) => String(h || '').toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '')
export const sameHost = (a, b) => { const x = normHost(a); const y = normHost(b); return !!x && !!y && x === y }

export class CredentialStore {
  constructor(dir) {
    this.file = path.join(dir, 'credentials.json')
    this.entries = []
    this.blocked = []
    this.load()
    // 同上：旧 safeStorage 密文的迁移由菜单手动触发，避免启动时被钥匙串授权阻塞。
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) || {}
      this.entries = Array.isArray(raw.entries) ? raw.entries : []
      this.blocked = Array.isArray(raw.blocked) ? raw.blocked : []
    } catch {
      this.entries = []
      this.blocked = []
    }
    return this.entries
  }

  persist() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify({ schema: SCHEMA, entries: this.entries, blocked: this.blocked }, null, 2))
    } catch (e) { console.error('[cred] persist', e?.message) }
  }

  // ---- 加解密 ----
  // 2026-11-05 鱼仔：不要每次调用系统钥匙串 → 改用本地 AES-256-GCM（local-crypto.js）
  enc(pw) { return seal(pw) }

  dec(s) {
    if (!s) return ''
    try {
      if (isLocal(s)) return openLocal(s)
      if (s.startsWith('b64:')) return Buffer.from(s.slice(4), 'base64').toString('utf8')
      // v1:（safeStorage）不在这里解密 —— 会阻塞主线程等钥匙串授权，交给 migrateSecrets() 手动处理
      if (s.startsWith('v1:')) return ''
    } catch (e) { console.error('[cred] decrypt', e?.message) }
    return ''
  }

  /** 旧 safeStorage 密文 → 明文（只在手动迁移时调用，可能触发一次钥匙串授权） */
  decLegacy(s) {
    if (!s) return ''
    if (s.startsWith('l1:')) return openLocal(s)
    if (s.startsWith('b64:')) return Buffer.from(s.slice(4), 'base64').toString('utf8')
    if (s.startsWith('v1:')) {
      try { return safeStorage.decryptString(Buffer.from(s.slice(3), 'base64')) } catch (e) { console.error('[cred] 旧密文解密失败', e?.message); return '' }
    }
    return ''
  }

  /** 把旧的 safeStorage / b64 密码一次性转成本地加密格式 */
  migrateSecrets() {
    let changed = 0
    for (const e of this.entries) {
      const v = e.passwordEnc || ''
      if (!v || isLocal(v)) continue
      const plain = this.decLegacy(v)
      if (!plain) { console.warn('[cred] 旧密码无法解密，需要重新填写：' + (e.host || '') + ' ' + (e.username || '')); continue }
      e.passwordEnc = this.enc(plain)
      changed++
    }
    // 令牌同理（老数据可能没有 tokenEnc 字段）
    for (const e of this.entries) {
      const v = e.tokenEnc || ''
      if (!v || isLocal(v)) continue
      const plain = this.decLegacy(v)
      if (!plain) { console.warn('[cred] 旧令牌无法解密，需要重新填写：' + (e.host || '') + ' ' + (e.username || '')); continue }
      e.tokenEnc = this.enc(plain)
      changed++
    }
    if (changed) { this.persist(); console.log('[cred] 已迁移 ' + changed + ' 条密码到本地加密') }
    return changed
  }

  /** 取明文密码：只有自动填充会用，且只在主进程内使用，绝不下发到渲染层 */
  password(entry) { return this.dec(entry?.passwordEnc) }

  /** 取明文令牌（Token）：与密码同一套本地 AES-256-GCM，按需解密 */
  token(entry) { return this.dec(entry?.tokenEnc) }

  /** 对外的脱敏视图（不含密码） */
  publicEntry(e) {
    return {
      id: e.id,
      host: e.host,
      origin: e.origin || '',
      mode: e.mode || 'phone',
      account: e.account || '',
      username: e.username || '',
      // 自定义显示名（只在「已保存的密码」面板里用；空 = 回落成网址名）
      label: e.label || '',
      enterprise: e.enterprise || '',
      containerId: e.containerId || '',
      containerName: e.containerName || '',
      hits: e.hits || 0,
      manual: !!e.manual,
      hasPassword: !!e.passwordEnc,
      hasToken: !!e.tokenEnc,
      createdAt: e.createdAt || 0,
      updatedAt: e.updatedAt || 0,
      lastUsedAt: e.lastUsedAt || 0,
    }
  }

  /** opts.reveal=true 时带上明文密码（只给「已保存的密码」面板用，2026-11-12 鱼仔要求账号密码可见） */
  list(query = {}, opts = {}) {
    let out = this.entries.slice()
    if (query.host) out = out.filter((e) => e.host === query.host)
    if (query.containerId) out = out.filter((e) => e.containerId === query.containerId)
    // 2026-11-12 鱼仔：设置里的「已保存的密码」只列网站账号；容器登录账号只在容器右键「登录账号」里看
    if (query.sitesOnly) out = out.filter((e) => !e.containerId)
    if (query.fxiaoke) out = out.filter((e) => /(^|\.)fxiaoke\.com$/i.test(e.host || ''))
    out.sort((a, b) => (b.lastUsedAt || b.updatedAt || 0) - (a.lastUsedAt || a.updatedAt || 0))
    return out.map((e) => {
      const v = this.publicEntry(e)
      if (opts.reveal) v.password = this.password(e)
      return v
    })
  }

  /** 精确匹配：同站点 + 同登录方式 + 同企业账号 + 同用户名 */
  match({ host, mode, account, username }) {
    const m = mode || 'phone'
    const acc = account || ''
    return this.entries.find((e) => e.host === host && (e.mode || 'phone') === m && (e.account || '') === acc && e.username === username) || null
  }

  isBlocked(host) { return this.blocked.includes(host) }
  block(host) { if (host && !this.blocked.includes(host)) { this.blocked.push(host); this.persist() } }

  save({ host, origin, mode, account, username, password, token, label, containerId, containerName, enterprise }) {
    const now = Date.now()
    const existing = this.match({ host, mode, account, username })
    if (existing) {
      if (typeof password === 'string') existing.passwordEnc = this.enc(password)
      existing.updatedAt = now
      if (containerId) { existing.containerId = containerId; existing.containerName = containerName || existing.containerName }
      if (typeof enterprise === 'string' && enterprise) existing.enterprise = enterprise
      if (typeof label === 'string') existing.label = label.trim()
      // token 可选：不传 = 保持原令牌；传空串 = 清空
      if (typeof token === 'string') existing.tokenEnc = this.enc(token)
      this.persist()
      return this.publicEntry(existing)
    }
    const entry = {
      id: nid('cred'),
      host,
      origin: origin || '',
      mode: mode || 'phone',
      account: account || '',
      username,
      passwordEnc: this.enc(password),
      tokenEnc: this.enc(token),
      label: (label || '').trim(),
      containerId: containerId || '',
      containerName: containerName || '',
      enterprise: enterprise || '',
      hits: 0,
      createdAt: now,
      updatedAt: now,
      lastUsedAt: 0,
    }
    this.entries.push(entry)
    this.persist()
    return this.publicEntry(entry)
  }

  updatePassword(id, password) {
    const e = this.entries.find((x) => x.id === id)
    if (!e) return null
    e.passwordEnc = this.enc(password)
    e.updatedAt = Date.now()
    this.persist()
    return this.publicEntry(e)
  }

  /** 取一条凭据的明文密码（面板「已保存的密码」展示 / 编辑用；空串 = 无密码或旧密文读不出来） */
  reveal(id) {
    const e = this.rawById(id)
    return e ? this.password(e) : null
  }

  /**
   * 按需解密令牌（Token）。返回结构固定，前端可据此明确提示，不会静默假装复制成功。
   * { ok, id, token, empty, reason? }
   */
  revealToken(id) {
    const e = this.rawById(id)
    if (!e) return { ok: false, id: String(id || ''), token: '', empty: true, reason: 'not-found' }
    const token = this.token(e)
    if (!token) {
      return { ok: true, id: e.id, token: '', empty: true, reason: e.tokenEnc ? 'undecryptable' : 'no-token' }
    }
    return { ok: true, id: e.id, token, empty: false }
  }

  /**
   * 修改一条已保存的凭据：用户名 / 站点 / 账套 / 备注名 / 企业名称 / 密码 / 令牌。
   * password 传空串 = 保持原密码不变（和容器设置里的手动录入一致，避免误清空）；
   * token 传空串 = 清空令牌；不传 = 保持不变。
   * 改用户名时先查重：同站点 + 同登录方式 + 同企业账号下不允许出现两个相同账号。
   */
  update(id, patch = {}) {
    const e = this.entries.find((x) => x.id === id)
    if (!e) return null
    const nextUsername = typeof patch.username === 'string' ? patch.username.trim() : null
    const nextAccount = typeof patch.account === 'string' ? patch.account.trim() : null
    const nextMode = (typeof patch.mode === 'string' && patch.mode) ? patch.mode : (e.mode || 'phone')
    if (nextUsername !== null && nextUsername !== e.username) {
      const clash = this.entries.find((x) => x.id !== e.id && x.host === e.host && (x.mode || 'phone') === nextMode && (x.account || '') === (nextAccount ?? (e.account || '')) && (x.username || '') === nextUsername)
      if (clash) return { ok: false, error: '该站点下已存在相同账号' }
    }
    if (nextUsername !== null) e.username = nextUsername
    if (nextAccount !== null) e.account = nextAccount
    if (typeof patch.enterprise === 'string') e.enterprise = patch.enterprise.trim()
    // 登录方式：填了企业账号 = enterprise，清空 = phone（2026-11-12 面板里直接改企业账号）
    if (typeof patch.mode === 'string' && patch.mode) e.mode = patch.mode
    if (typeof patch.label === 'string') e.label = patch.label.trim()
    if (typeof patch.host === 'string' && patch.host.trim()) {
      const next = patch.host.trim().toLowerCase()
      if (next !== e.host) { e.host = next; e.origin = 'https://' + next }
    }
    if (typeof patch.password === 'string' && patch.password !== '') e.passwordEnc = this.enc(patch.password)
    if (typeof patch.token === 'string') e.tokenEnc = this.enc(patch.token)
    e.updatedAt = Date.now()
    this.persist()
    return { ok: true, ...this.publicEntry(e) }
  }

  setEnterprise(id, enterprise) {
    const e = this.entries.find((x) => x.id === id)
    if (!e || !enterprise || e.enterprise === enterprise) return e ? this.publicEntry(e) : null
    e.enterprise = enterprise
    e.updatedAt = Date.now()
    this.persist()
    return this.publicEntry(e)
  }

  touch(id) {
    const e = this.entries.find((x) => x.id === id)
    if (!e) return null
    e.lastUsedAt = Date.now()
    e.hits = (e.hits || 0) + 1
    this.persist()
    return e
  }

  /**
   * 自动填充用：优先该容器自己的凭据，其次同站点任意条目。
   * strict=true 时只接受本容器的凭据 —— 纷享自动登录必须用 strict：
   * 一个容器就是一个账号身份，绝不能用别的容器记的密码登录，否则会互相顶号。
   */
  pickForAutoLogin({ containerId, host, strict = false }) {
    // host 归一：去端口、去 www —— 内网自建站点常换 IP/别名/端口（鱼仔 m17766 的飞牛 NAS）
    const norm = normHost
    const want = norm(host)
    const sameHost = this.entries.filter(
      (e) => e.host === host || (host && e.host && e.host.endsWith(host.replace(/^www\./, ''))) || (want && norm(e.host) === want)
    )
    const mine = sameHost.filter((e) => e.containerId === containerId)
    if (strict && !mine.length) return null
    const pool = mine.length ? mine : sameHost
    if (!pool.length) return null
    pool.sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0))
    return pool[0]
  }

  /**
   * 「点击账号/密码框弹出建议」用：只取 **本容器 + 同站点** 的条目。
   * 不跨容器：一个容器就是一个账号身份，A 容器记的账号不该出现在 B 容器的页面上（否则又是"乱填"）。
   * 2026-11-07 鱼仔要求。
   */
  candidatesFor({ host, containerId }) {
    if (!host || !containerId) return []
    return this.entries
      .filter((e) => e.containerId === containerId && e.passwordEnc && sameHost(e.host, host))
      .sort((a, b) => (b.lastUsedAt || b.updatedAt || 0) - (a.lastUsedAt || a.updatedAt || 0))
      .map((e) => this.publicEntry(e))
  }

  /** 按 id 取原始条目（含密文，只在主进程内部用，绝不下发渲染层） */
  rawById(id) { return this.entries.find((e) => e.id === id) || null }

  /**
   * 手动录入（容器设置里显式填写，不依赖页面上的"保存密码"气泡）。
   * 规则：一个容器 + 一个站点只保留一条登录信息 —— 换了企业账号/账号就把旧的删掉，
   * 否则同容器会出现两条凭据，自动登录时互相打架。
   */
  saveManual({ host = 'www.fxiaoke.com', origin, mode, account, username, password, token, label, containerId, containerName, enterprise }) {
    const now = Date.now()
    const norm = (h) => String(h || '').replace(/^www\./, '').toLowerCase()
    const old = this.entries.find((e) => e.containerId === containerId && norm(e.host) === norm(host))
    this.entries = this.entries.filter((e) => !(e.containerId === containerId && norm(e.host) === norm(host)))
    const entry = {
      id: old?.id || nid('cred'),
      host,
      origin: origin || 'https://' + host,
      mode: mode || 'phone',
      account: account || '',
      username,
      passwordEnc: this.enc(password),
      // token 可选：不传就沿用旧条目（兼容老数据无 token 字段）
      tokenEnc: typeof token === 'string' ? this.enc(token) : (old?.tokenEnc || ''),
      label: typeof label === 'string' ? label.trim() : (old?.label || ''),
      containerId: containerId || '',
      containerName: containerName || '',
      enterprise: enterprise || old?.enterprise || '',
      hits: old?.hits || 0,
      createdAt: old?.createdAt || now,
      updatedAt: now,
      lastUsedAt: old?.lastUsedAt || 0,
      manual: true,
    }
    this.entries.push(entry)
    this.persist()
    return this.publicEntry(entry)
  }

  /** 取某容器某站点的原始条目（含 passwordEnc，只在主进程内部用） */
  rawForContainer(containerId, host = 'www.fxiaoke.com') {
    const norm = (h) => String(h || '').replace(/^www\./, '').toLowerCase()
    return this.entries.find((e) => e.containerId === containerId && norm(e.host) === norm(host)) || null
  }

  /** 清掉某个容器记住的登录信息 */
  clearForContainer(containerId) {
    const before = this.entries.length
    this.entries = this.entries.filter((e) => e.containerId !== containerId)
    if (this.entries.length !== before) { this.persist(); return before - this.entries.length }
    return 0
  }

  remove(id) {
    const before = this.entries.length
    this.entries = this.entries.filter((e) => e.id !== id)
    if (this.entries.length !== before) { this.persist(); return true }
    return false
  }
}
