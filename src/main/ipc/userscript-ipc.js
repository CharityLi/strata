// 内置用户脚本宿主的 IPC（主进程侧）。
// 页面 → preload → 这里 → userscripts.js。桥的注入与 GM_* 实现见 preload/userscript-host.cjs。
//
// 发送方分类（t133 补齐来源校验时定的，动这条线之前先读）：
//  · 容器页面必须能调（10 条）：bootstrap / gmGet / gmSet / gmDel / log / ran / menu / notify / xhr / download。
//    它们是 preload/userscript-host.cjs 暴露给页面主世界的桥（__fxkUsBridge）与 GM_* 的落地通道 ——
//    补 isShellSender 会当场把用户脚本打死（页面不是 BrowserWindow，永远过不了壳判据）。
//    这些通道的越权约束放在下游：xhr / download 都过 userscripts.targetAllowed（@connect 授权域），
//    bootstrap 只按「发送方页面自己的 URL」算注入范围（调用方传入的 href 不可信，t135 A2）；
//    menu 登记前用本页 bootstrap 命中清单校验 scriptId（t135 A1：不校验的话页面能给任意脚本
//    挂假菜单，用户看到的脚本归属就成了假的）。
//  · 只该由壳窗口发起（8 条）：runMenu / list / denials / info / installUrl / installFile / toggle / remove。
//    装脚本、改开关、读脚本清单与拦截记录都不该由容器页面发起。本轮统一加 guardShell ——
//    纵深防御，且与 t106 的三条 views 通道用同一份判据（src/main/ipc/sender-guard.js），
//    拒绝时留一行 '[ipc] 拒绝 <通道>：来源不是壳窗口（wc=… url=…）'，便于以后排查。
//    判据为什么抽成独立模块、而不是让本模块反向 import index.js 取：那样是 ESM 循环依赖，
//    顶层求值形态实测抛 ReferenceError: Cannot access 'SHELL_ENTRY_RE' before initialization
//    （TDZ）；handler 内调用的真实形态下 typeof isShellSender === 'function'、调用正常，
//    所以「某些启动路径下才炸」只是静态推断、并未实测（t135 A3 改成事实表述）。
//    抽模块的理由是防将来有人在顶层使用它，以及防判据在多个模块里各写一份慢慢漂移。
//  · 零发送方（1 条）：fxk:us:openTab —— 全仓 grep 没有 'fxk:us:openTab' 发送点，
//    GM_openInTab 走的是 window.open（见 userscript-host.cjs 的 GM_openInTab）。
//    既不补校验也不在本轮删除（删通道不属于本单范围），登记待清理。
import path from 'node:path'
import { guardShell } from './sender-guard.js'

/**
 * 发送方页面自己的地址（只有 http(s) 才算）。
 * bootstrap 用它算「本页该注入哪些脚本」。以前用的是调用方传上来的 p.href，而那个值完全由
 * 调用方决定 —— 一个非壳窗口传别家站点的 href 就能拿到那家站点命中脚本的完整源码（t135 A2）。
 * 正确答案本来就在 e.sender 上，没理由信参数。
 * 取不到时返回空串（about:blank / chrome-error:// 之类），调用方自行决定要不要回退。
 */
function pageUrlOf(wc) {
  try {
    const u = wc && wc.getURL ? String(wc.getURL() || '') : ''
    if (/^https?:/i.test(u)) return u
  } catch {}
  return ''
}

export function registerUserscriptIpc({
  ipcMain, userscripts, webContents, getWindow, manager, dialog, app, fs,
  catalog, dlRunner, scopeCid, ownerOfWc, pushDownloads,
}) {
  // 「当前活动容器的页面」候选列表：同一个脚本开在多个容器时，菜单点击要落在
  // 用户正在看的那个页面上。活动页签排第一，同容器其它页签兜底。
  const activeWcIds = () => {
    const out = []
    try {
      const c = manager.activeId ? manager.get(manager.activeId) : null
      if (!c) return out
      const tabIds = []
      if (c.activeTabId) tabIds.push(c.activeTabId)
      if (c.tabs && typeof c.tabs.keys === 'function') {
        for (const id of c.tabs.keys()) if (!tabIds.includes(id)) tabIds.push(id)
      }
      for (const t of tabIds) {
        const wid = manager.webContentsIdOf ? manager.webContentsIdOf(t) : null
        if (wid) out.push(wid)
      }
    } catch {}
    return out
  }
  ipcMain.on('fxk:us:bootstrap', (e, p) => {
    let out = []
    // 页面重新装载：这个 webContents 的旧菜单已经失效（闭包跟着旧页面走了），先清空。
    // 同时登记生命周期：页面销毁（5 条死法任一）后由 userscripts 自己清掉登记。
    try { userscripts.clearMenusOf(e.sender.id); userscripts.watchMenuOwner(e.sender) } catch {}
    // 注入范围只按发送方页面自己的 URL 算（见 pageUrlOf），参数 href 一律不看。
    // 为什么不保留「取不到就回退参数」：那个回退正好是被利用的那条路 —— 非壳窗口加载
    // 一个 http 页面后传别家站点的 href，就能拿到那家命中脚本的完整源码（t135 A2 实测）。
    // 而「取不到」只发生在 data: / about:blank 这类非 http(s) 页面，它们本来也不该注入
    // 网页脚本（preload 的 boot() 同样先判协议就 return），退化结果是无脚本可用，不是越权。
    const url = pageUrlOf(e.sender)
    let ok = true
    try { out = userscripts.bootstrap(url) }
    catch (err) { ok = false; console.log('[userscript] bootstrap', err?.message) }
    // 记下本页命中的脚本，menu 登记时用它校验归属（t135 A1）。只有 bootstrap 成功才记：
    // 失败时 out 是空数组，记成空集会把这一页所有脚本菜单误判成伪造。
    if (ok) {
      try { userscripts.notePageHits(e.sender.id, (out || []).map((s) => (s && s.id))) } catch {}
    }
    e.returnValue = out
  })
  ipcMain.on('fxk:us:gmGet', (e, p) => { e.returnValue = userscripts.gmGet(String(p?.id || ''), String(p?.key || ''), p?.def) })
  ipcMain.on('fxk:us:gmSet', (e, p) => { e.returnValue = userscripts.gmSet(String(p?.id || ''), String(p?.key || ''), p?.value) })
  ipcMain.on('fxk:us:gmDel', (e, p) => { e.returnValue = userscripts.gmDel(String(p?.id || ''), String(p?.key || '')) })
  ipcMain.on('fxk:us:log', (_e, p) => {
    if (p?.text) console.log('[userscript]', String(p.text).slice(0, 2000))
  })
  ipcMain.on('fxk:us:ran', (e, p) => {
    // 优先用发送方真实地址：p.href 是页面自报的，只在取不到现址时当兜底线索（纯日志用途）
    const at = pageUrlOf(e.sender) || String(p?.href || '')
    console.log('[userscript] 已注入', p?.id, '<-', at.slice(0, 120))
  })
  // menuId 是脚本声明的稳定身份（preload 第三参传上来），name 只是显示文案。
  // 这里顺带登记页面生命周期，页面没了就自动清登记，不依赖各条销毁路径自己记得清。
  ipcMain.on('fxk:us:menu', (e, p) => {
    const sid = String(p?.id || '')
    const url = pageUrlOf(e.sender)
    // 归属校验（t135 A1）：scriptId 由页面传上来，不能盲信 —— 不校验时页面能把菜单挂到任意
    // 脚本名下，壳侧菜单里就出现假的归属（用户以为点的是官方脚本的菜单）。
    let gate = { ok: false, reason: '校验未执行' }
    try { gate = userscripts.canRegisterMenu(sid, e.sender.id, url) }
    catch (err) { gate = { ok: false, reason: '校验异常：' + (err?.message || err) } }
    if (!gate.ok) {
      // 留痕但不抛：这条通道是 send（页面主世界拿不到返回值），抛了只会变成一条无主的报错。
      console.warn('[ipc] 拒绝 fxk:us:menu：' + gate.reason
        + '（wc=' + e.sender.id + ' url=' + (url || 'n/a') + ' scriptId=' + (sid || 'n/a') + '）')
      return
    }
    try {
      userscripts.watchMenuOwner(e.sender)
      userscripts.registerMenu(sid, String(p?.name || ''), e.sender.id, String(p?.menuId || ''))
    } catch {}
  })
  // 点脚本菜单：菜单的 fn 是页面主世界里的闭包，只能回那个页面执行
  // 发起方必须是壳（设置页/页签右键菜单都经 preload.cjs 的 us.runMenu）；容器页面没有这条出口。
  ipcMain.handle('fxk:us:runMenu', async (e, p) => {
    if (!guardShell('fxk:us:runMenu', e)) return { ok: false, reason: '拒绝：来源不是壳窗口' }
    try {
      const wantMenuId = String(p?.menuId || '')
      const wantName = String(p?.name || '')
      // 定位顺序见 userscripts.findMenu 的注释：menuId 认身份，preferWcIds 落到当前活动容器的页面
      const rec = userscripts.findMenu(String(p?.scriptId || ''), {
        menuId: wantMenuId, name: wantName, preferWcIds: activeWcIds(),
      })
      if (!rec || !rec.wcId) return { ok: false, reason: '菜单没有注册（页面可能已关闭，或脚本还没生效）' }
      const wc = webContents.fromId(rec.wcId)
      if (!wc || wc.isDestroyed()) return { ok: false, reason: '页面已关闭' }
      // 页面里同样先按 menuId 找，再按 name 回退（没声明 menuId 的老脚本）
      const code = '(function(){var list=window.__fxkUsMenu||[];var mid=' + JSON.stringify(wantMenuId)
        + ';var nm=' + JSON.stringify(wantName)
        + ';var m=mid?(list.find(function(x){return x.menuId===mid})||list.find(function(x){return x.name===nm}))'
        + ':list.find(function(x){return x.name===nm});'
        + 'if(m&&typeof m.fn==="function"){m.fn();return true}return false})()'
      const done = await wc.executeJavaScript(code, true)
      return { ok: !!done, reason: done ? '' : '页面里找不到这个菜单项' }
    } catch (err) { return { ok: false, reason: String(err?.message || err) } }
  })
  ipcMain.on('fxk:us:notify', (_e, p) => {
    try { getWindow()?.webContents.send('fxk:us:notify', { title: p?.title || '', text: p?.text || '' }) } catch {}
  })
  ipcMain.handle('fxk:us:xhr', async (e, p) => {
    try { return await userscripts.gmXhr(e.sender, p) }
    catch (err) { return { status: 0, statusText: 'error', error: String(err?.message || err), responseText: '' } }
  })
  ipcMain.handle('fxk:us:download', async (e, p) => {
    const url = String(p?.url || '')
    if (!/^https?:/i.test(url)) return { ok: false, error: '不是 http(s) 直链' }
    // 特权收口（t127）：下载与跨域请求共用同一份授权域判据。
    // 只堵 xhr 不堵 download 等于没堵 —— 页面照样能借脚本把任意地址的文件落盘。
    // kind='download' 只影响拒绝记录的展示分类（t131 A4），判据与 xhr 侧完全同一函数。
    const gate = userscripts.targetAllowed(e.sender.getURL ? e.sender.getURL() : '', url, 'download')
    if (!gate.ok) return { ok: false, error: gate.error }
    // 直链大多带鉴权（网盘尤其如此）：把脚本给的请求头 + 当前分区的 Cookie/UA 一起带上，
    // 否则 http 引擎拿到的只会是一张 401/403 的回执，任务直接 interrupted。
    const headers = {}
    const given = p?.headers && typeof p.headers === 'object' ? p.headers : {}
    for (const k of Object.keys(given)) {
      const key = k.toLowerCase()
      if (key === 'referer' || key === 'origin' || key === 'user-agent' || key === 'cookie') {
        if (given[k]) headers[key] = String(given[k])
      }
    }
    if (p?.referer && !headers.referer) headers.referer = String(p.referer)
    try {
      const ses = e.sender.session
      const ua = e.sender.getUserAgent?.()
      if (ua) headers['user-agent'] = ua
      const jar = await ses.cookies.get({ url })
      if (jar?.length) headers.cookie = jar.map((c) => c.name + '=' + c.value).join('; ')
    } catch {}
    const rec = dlRunner.add({
      url,
      filename: p?.name || '',
      headers,
      via: 'userscript',
      containerId: scopeCid('downloads', ownerOfWc(e.sender)?.containerId),
    })
    if (!rec?.ok) return rec
    pushDownloads()
    // 关键：等任务真正结束再回话，让 GM_download 的 onload 名副其实
    const done = await dlRunner.waitForTerminal(rec.id)
    return Object.assign({ id: rec.id }, done)
  })
  // 死通道（见文件头分类第三条）：全仓无发送方。保留现状，等后续清理时一起删。
  ipcMain.handle('fxk:us:openTab', (e, p) => {
    const own = ownerOfWc(e.sender)
    const cid = own?.containerId || manager.activeId
    try {
      const t = manager.createTab(cid, String(p?.url || ''), { background: !p?.active })
      return { ok: true, tabId: t?.id || null }
    } catch (err) { return { ok: false, error: String(err?.message || err) } }
  })
  // ---- 以下 8 条只该由壳窗口发起（t133）：拒绝时返回该通道的「空结果」，形状与正常空态一致，
  //      免得调用方拿到 null 再抛 TypeError；同时 guardShell 已打一行 '[ipc] 拒绝 …' 日志。----
  ipcMain.handle('fxk:us:list', (e) => (guardShell('fxk:us:list', e) ? userscripts.listScripts() : []))
  // t131 A4：设置页要显示「最近被拦了什么」，现场数据在主进程（跨站请求发生在这里，
  // 渲染层拿不到）。只读、内存 ring，不落盘；它同样是壳才能读的东西（拦截记录含用户访问过的域）。
  ipcMain.handle('fxk:us:denials', (e) => (guardShell('fxk:us:denials', e) ? userscripts.denialLog() : []))
  ipcMain.handle('fxk:us:info', (e) => (guardShell('fxk:us:info', e)
    ? { dir: path.join(app.getPath('userData'), 'userscripts'), builtin: catalog }
    : { dir: '', builtin: [] }))
  ipcMain.handle('fxk:us:installUrl', async (e, p) => {
    if (!guardShell('fxk:us:installUrl', e)) return { ok: false, error: '拒绝：来源不是壳窗口' }
    try {
      const rec = await userscripts.installFromUrl(String(p?.url || ''), { channel: p?.channel || 'manual' })
      return { ok: true, script: rec }
    } catch (err) { return { ok: false, error: String(err?.message || err) } }
  })
  ipcMain.handle('fxk:us:installFile', async (e) => {
    if (!guardShell('fxk:us:installFile', e)) return { ok: false, error: '拒绝：来源不是壳窗口' }
    const r = await dialog.showOpenDialog(getWindow(), {
      title: '选择用户脚本',
      filters: [{ name: '用户脚本', extensions: ['js'] }],
      properties: ['openFile'],
    })
    if (r.canceled || !r.filePaths?.[0]) return { ok: false, error: '已取消' }
    try {
      const text = fs.readFileSync(r.filePaths[0], 'utf8')
      const rec = await userscripts.installFromSource(text, { sourceUrl: 'file://' + r.filePaths[0], channel: 'local' })
      return { ok: true, script: rec }
    } catch (err) { return { ok: false, error: String(err?.message || err) } }
  })
  ipcMain.handle('fxk:us:toggle', (e, p) => (guardShell('fxk:us:toggle', e) ? userscripts.setEnabled(String(p?.id || ''), !!p?.on) : false))
  ipcMain.handle('fxk:us:remove', (e, p) => (guardShell('fxk:us:remove', e) ? userscripts.removeScript(String(p?.id || '')) : false))
}
