/**
 * 系统级 IPC：网关地址、应用信息、内存与睡眠页签（power 管理器）。
 * 从 index.js 外移；power / manager 是主进程后期才 new 的模块级变量，所以用 getter 注入。
 */
export function registerSystemIpc({ ipcMain, app, getPower, getManager, getGateway, getGatewayInfo }) {
  ipcMain.handle('fxk:gatewayInfo', () => getGatewayInfo())

  // 网关句柄是可选的（index.js 可能还没把 getGateway 传进来）：
  // 没传时所有 Agent 状态接口都安全返回空状态，不能因为一个注入没到位就整个 IPC 崩掉。
  const gatewayOf = () => {
    try { return typeof getGateway === 'function' ? getGateway() : null } catch { return null }
  }

  /** 统一拼一份网关状态：优先取运行时句柄，其次回退到 gatewayInfo（只有 port/token） */
  const agentStatus = () => {
    const gw = gatewayOf()
    let info = null
    try { info = gw?.getInfo?.() || null } catch { info = null }
    let port = info?.port ?? null
    if (!port) { try { port = getGatewayInfo?.()?.port ?? null } catch { port = null } }
    let paused = !!info?.paused
    if (info == null) { try { paused = !!gw?.isPaused?.() } catch { paused = false } }
    let activeContainers = 0
    try { activeContainers = getManager()?.agentActive?.size || 0 } catch { activeContainers = 0 }
    return { online: !!(info?.running || port), port: port ?? null, paused, activeContainers }
  }

  // 智能体活动抽屉：近期操作记录（默认 30 条）
  ipcMain.handle('fxk:agent:ops', (_e, n) => {
    const gw = gatewayOf()
    if (!gw || typeof gw.getRecentOps !== 'function') return []
    try { return gw.getRecentOps(Number(n) || 30) || [] } catch { return [] }
  })
  ipcMain.handle('fxk:agent:status', () => agentStatus())
  ipcMain.handle('fxk:agent:pause', (_e, paused) => {
    const gw = gatewayOf()
    try { gw?.setPaused?.(!!paused) } catch { /* 网关未启动：无状态可切 */ }
    return agentStatus()
  })
  ipcMain.handle('fxk:power:stats', () => {
    const st = getPower()?.stats() || null
    if (!st) return null
    // 省下的内存按「每个被休眠页签平均常驻」粗算，用于侧栏那行「已休眠 N 个 · 省 X MB」
    let avgMB = 80
    try {
      const tabs = app.getAppMetrics().filter((x) => x.type === 'Tab' && x.memory)
      if (tabs.length) {
        const total = tabs.reduce((n, x) => n + (x.memory.workingSetSize || 0), 0)
        avgMB = Math.max(30, Math.round(total / tabs.length / 1024))
      }
    } catch {}
    st.avgMB = avgMB
    st.savedMB = Math.round(st.frozenCount * avgMB)
    return st
  })

  // ── 睡眠标签页 ────────────────────────────────────────────────
  ipcMain.handle('fxk:power:freeze', (_e, tabId) => (tabId ? !!getPower()?.freeze(tabId, 'manual') : false))
  ipcMain.handle('fxk:power:wake', async (_e, tabId) => {
    if (!tabId) return false
    await getPower()?.thaw(tabId, { force: true })
    return true
  })
  ipcMain.handle('fxk:power:freezeAll', () => {
    if (!getManager() || !getPower()) return { frozen: 0, loaded: 0 }
    // 只保「当前容器当前页签」；其它容器虽各自选中一个页签，但用户此刻看不到，
    // 一刀休眠掉最省内存，切回去时 activate 链路会自动 thaw 回来。
    const cur = getManager().get(getManager().activeId)
    const keep = new Set()
    if (cur && cur.activeTabId) keep.add(cur.activeTabId)
    let n = 0
    let loaded = 0
    for (const c of getManager().items.values()) {
      for (const t of c.tabs.values()) {
        if (keep.has(t.id)) continue
        if (getManager().webContentsIdOf?.(t.id)) loaded++
        if (getPower().freeze(t.id, 'manual')) n++
      }
    }
    return { frozen: n, loaded }
  })
  ipcMain.handle('fxk:power:wakeAll', async () => {
    const st = getPower()?.stats()
    if (!st) return 0
    for (const id of st.frozen) { try { await getPower().thaw(id, { force: true }) } catch {} }
    return st.frozenCount
  })
  ipcMain.handle('fxk:power:setIdleMinutes', (_e, minutes) => {
    const m = Math.max(1, Math.min(240, Number(minutes) || 5))
    getManager()?.patchSettings({ idleMinutes: m })
    getPower()?.setIdleMs(m * 60 * 1000)
    return m
  })

ipcMain.handle('fxk:appInfo', () => ({
  name: app.getName(),
  version: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  userData: app.getPath('userData'),
}))
  ipcMain.handle('fxk:power:sweep', () => getPower()?.sweep() ?? 0)

  // 点击波纹：preload 在页面里同步问一次，页面内所有点击（真实 / 脚本合成 / Agent）都画一圈
  ipcMain.on('fxk:click-ripple', (e) => {
    let on = true
    try { on = getManager()?.readSettings?.().clickRipple !== false } catch { /* 读不到就按默认开 */ }
    e.returnValue = on
  })
}
