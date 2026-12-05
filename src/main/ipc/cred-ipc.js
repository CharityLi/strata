/**
 * 账号密码记忆与自动登录 IPC（从 index.js 拆出）。
 */
export function registerCredIpc ({ ipcMain, getManager, getLogin, wcOf, credPreloadUrl }) {
  const needSeen = new Map()
  // 令牌 / 条目创建这类操作只到 store 层（LoginManager 已持有 store，且不允许在本波次改动它）
  const storeOf = () => {
    const login = getLogin()
    return login && login.store ? login.store : null
  }
  const tabOfSender = (e) => {
    try { return getManager().tabIdOfWebContents(e.sender.id) || '' } catch { return '' }
  }

  ipcMain.handle('fxk:cred:preload-url', () => credPreloadUrl)
  ipcMain.handle('fxk:login:capture', (e, payload) => {
    const login = getLogin()
    if (!login) return { ok: false, reason: 'not-ready' }
    return login.handleCapture({ ...payload, tabId: tabOfSender(e) })
  })
  ipcMain.handle('fxk:cred:resolve', (_e, { token, action }) => (getLogin() ? getLogin().resolve(token, action) : { ok: false }))
  ipcMain.handle('fxk:cred:list', (_e, opts = {}) => (getLogin() ? getLogin().listAll({ sitesOnly: !!opts?.sitesOnly }, { reveal: !!opts?.reveal }) : []))
  ipcMain.handle('fxk:cred:reveal', (_e, id) => (getLogin() ? getLogin().reveal(id) : null))
  // 按需解密令牌（Token）：返回 { ok, id, token, empty, reason? }，空串时前端要明确提示
  ipcMain.handle('fxk:cred:reveal-token', (_e, id) => {
    const store = storeOf()
    if (!store) return { ok: false, id: String(id || ''), token: '', empty: true, reason: 'not-ready' }
    return store.revealToken(id)
  })
  // 新增一条站点凭据（「+ 手动添加」用）：站点 / 备注名 / 企业名称 / 企业账号 / 用户名 / 密码 / 令牌
  ipcMain.handle('fxk:cred:save', (_e, payload = {}) => {
    const store = storeOf()
    if (!store) return { ok: false, error: '凭据服务未就绪' }
    const username = String(payload.username || '').trim()
    const host = String(payload.host || '').trim().toLowerCase()
    if (!host) return { ok: false, error: '请填写站点（例如 www.fxiaoke.com）' }
    if (!username) return { ok: false, error: '请填写账号（手机号/邮箱/用户名）' }
    if (!String(payload.password || '') && !String(payload.token || '')) return { ok: false, error: '密码与令牌至少填一项' }
    const account = String(payload.account || '').trim()
    try {
      const entry = store.save({
        host,
        origin: String(payload.origin || ('https://' + host)),
        mode: String(payload.mode || (account ? 'enterprise' : 'phone')),
        account,
        username,
        password: String(payload.password || ''),
        token: String(payload.token || ''),
        label: String(payload.label || ''),
        enterprise: String(payload.enterprise || ''),
        containerId: String(payload.containerId || ''),
        containerName: String(payload.containerName || ''),
      })
      return { ok: true, entry }
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) }
    }
  })
  ipcMain.handle('fxk:cred:update', (_e, payload = {}) => (getLogin() ? getLogin().updateEntry(payload.id, payload.patch) : null))
  ipcMain.handle('fxk:cred:remove', (_e, id) => (getLogin() ? getLogin().removeEntry(id) : false))
  ipcMain.handle('fxk:cred:setEnterprise', (_e, { id, name }) => (getLogin() ? getLogin().setEnterprise(id, name) : false))
  ipcMain.handle('fxk:cred:autologin', async (_e, tabId) => {
    try { await getManager().ensureTabReady(tabId) } catch {}
    return getLogin() ? await getLogin().trigger(tabId) : { ok: false, reason: 'not-ready' }
  })
  ipcMain.handle('fxk:cred:suggest', (e, info = {}) => {
    const login = getLogin()
    if (!login) return { ok: false, items: [] }
    const tabId = tabOfSender(e)
    const found = tabId ? getManager().findTab(tabId) : null
    if (!found) return { ok: false, items: [] }
    let url = String(info.url || '')
    try { url = e.sender.getURL() || url } catch {}
    return login.suggest({ url, containerId: found.container.id })
  })
  ipcMain.handle('fxk:cred:suggest-fill', async (e, { entryId } = {}) => {
    const login = getLogin()
    if (!login) return { ok: false, reason: 'not-ready' }
    const tabId = tabOfSender(e)
    if (!tabId) return { ok: false, reason: 'no-tab' }
    return await login.fillSuggestion({ tabId, entryId })
  })
  ipcMain.handle('fxk:cred:container-get', (_e, containerId) => {
    const login = getLogin()
    return login ? login.containerCredential(containerId) : { ok: false, reason: 'not-ready' }
  })
  ipcMain.handle('fxk:cred:container-save', (_e, payload) => {
    const login = getLogin()
    if (!login) return { ok: false, reason: 'not-ready' }
    const manager = getManager()
    const c = manager.getContainer?.(payload?.containerId) || manager.containers?.get?.(payload?.containerId)
    return login.saveManual({ ...payload, containerName: c?.name || '' })
  })
  ipcMain.handle('fxk:cred:container-clear', (_e, containerId) => {
    const login = getLogin()
    return login ? login.clearContainer(containerId) : { ok: false, reason: 'not-ready' }
  })
  ipcMain.handle('fxk:login:need', (e) => {
    const login = getLogin()
    if (!login) return { ok: false }
    const tabId = tabOfSender(e)
    if (!tabId) return { ok: false }
    const now = Date.now()
    if (now - (needSeen.get(tabId) || 0) < 8000) return { ok: true, throttled: true }
    needSeen.set(tabId, now)
    const wc = wcOf(tabId)
    let url = ''
    try { url = wc?.getURL?.() || '' } catch {}
    if (!/^https?:\/\/([^/]+\.)?fxiaoke\.com(\/|$|:)/i.test(url)) return { ok: false, reason: 'not-fxk' }
    void login.maybeAutoLogin(tabId, { ignorePath: true, url })
    return { ok: true }
  })
}
