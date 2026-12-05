/**
 * 下载接管 + 内置下载引擎（2026-11-08 从 index.js 抽出，逻辑原样搬运）。
 *
 * 两条通道写进同一个 downloads 数组，壳 UI 完全复用「下载」面板：
 *   ① Electron 原生 will-download（页面自己发起的下载，带 DownloadItem，可暂停/续传）
 *   ② 内置引擎 createTaskRunner（粘贴直链、网盘解析、视频站，没有 DownloadItem）
 *
 * 本模块持有全部下载状态（downloads / downloadItems / blockedDownloadUrls），
 * 只通过 getWindow() / getManager() 反向依赖主进程，避免和 index.js 形成循环引用。
 */
/**
 * 「下载已发起」观察者（t140）。
 *
 * 为什么要有这个口子：will-download 是 session 级事件，一个分区只能挂到 session 上，
 * 没法给单个 webContents 再挂一次。而「新开的那个页签其实只是承接这次下载」属于页签策略
 * （主进程 index.js），不属于下载本体的职责。与其让 index.js 自己再 session.on 一遍
 * （多一份监听器，还要自己处理分区/时机/重复挂载），不如把本模块已经拿到的那次事件原样转发出去。
 */
const willDownloadListeners = new Set()

export function onWillDownload(fn) {
  if (typeof fn !== 'function') return () => {}
  willDownloadListeners.add(fn)
  return () => willDownloadListeners.delete(fn)
}

function notifyWillDownload(info) {
  for (const fn of willDownloadListeners) {
    try { fn(info) } catch (e) { console.error('[download] onWillDownload', e && e.message) }
  }
}

export function createDownloadService({
  app, path, fs, shell, ipcMain,
  createTaskRunner,
  getManager, getWindow,
  onPush,
  scopeCid, containerIdOfSession,
}) {
  const MAX_DOWNLOADS = 30
  let downloads = []
  let downloadSeq = 0
  let downloadsTimer = null
  // id -> Electron DownloadItem（不能进 IPC，也不落盘；用来暂停/继续/取消）
  const downloadItems = new Map()
  // 拦下来的「伪下载」URL（60s 内只提示一次，避免页面反复重载时刷屏）
  const blockedDownloadUrls = new Map()

  // ── 下载记录落盘 ──
  // 以前 downloads 只是内存数组，一重启面板就空了，用户点开看到「还没有下载记录」以为下载功能坏了。
  // 只存可序列化字段；不存 DownloadItem（跨进程不能传、重启后也失效）。
  const HISTORY_FILE = path.join(app.getPath('userData'), 'downloads-history.json')
  const HISTORY_MAX = 60
  let saveTimer = null

  function saveHistory() {
    if (saveTimer) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      try {
        const rows = downloads.slice(0, HISTORY_MAX).map((d) => ({
          id: d.id,
          filename: d.filename,
          url: d.url,
          host: d.host || '',
          state: d.state,
          paused: !!d.paused,
          received: d.received || 0,
          total: d.total || 0,
          savePath: d.savePath || '',
          startedAt: d.startedAt || 0,
          doneAt: d.doneAt || 0,
          fromUrl: d.fromUrl || '',
          note: d.note || '',
          engine: d.engine || 'electron',
          via: d.via || '',
          containerId: d.containerId || null,
        }))
        fs.writeFileSync(HISTORY_FILE, JSON.stringify(rows))
      } catch (e) {
        console.log('[download] save history failed:', e && e.message)
      }
    }, 1500)
  }

  function loadHistory() {
    try {
      const rows = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'))
      if (!Array.isArray(rows)) return
      downloads = rows.slice(0, HISTORY_MAX).map((d) => {
        // 重启后没有 DownloadItem / 引擎任务了：上次还在下载（或暂停）的条目一律降级成「已中断」，
        // 绝不能原样显示成「正在下载 0 B」并挂一个点了没反应的暂停按钮（F03，t45）。
        const wasLive = d.state === 'progressing' || d.state === 'paused'
        return {
          ...d,
          state: wasLive ? 'interrupted' : d.state,
          // paused / speed 也是上一进程的瞬时状态，必须一起清：
          //   ① paused=true 会让行渲染带 .paused 类，且 actsFor 把「继续下载」当成可用操作，
          //      点了只会拿到「下载已结束」—— 用户看到的是假按钮；
          //   ② speed 留的是上次的瞬时速度，重启后那条记录显示「· 0 B/秒」更迷惑。
          paused: false,
          speed: 0,
          // 给「已中断」补一句人话，不然只剩两个字，用户不知道是网络断了还是应用崩了
          note: wasLive ? '进程已退出，上次下载未完成' : (d.note || ''),
        }
      })
      // 续上 id 序号，避免新下载和历史条目撞 id
      for (const d of downloads) {
        const n = parseInt(String(d.id || '').replace(/\D/g, ''), 10)
        if (Number.isFinite(n) && n > downloadSeq) downloadSeq = n
      }
    } catch {}
  }

  loadHistory()

  /**
   * 已完成的条目要额外告诉面板「文件还在不在」：Edge 里被删掉的文件在列表里显示「已删除」，
   * 点它也不再尝试打开。面板每 80ms 刷新一次，不能每条都 stat，按路径缓存 10 秒。
   */
  const existsCache = new Map()
  function fileExists(p) {
    const now = Date.now()
    const hit = existsCache.get(p)
    if (hit && now - hit.at < 10000) return hit.ok
    let ok = false
    try { ok = fs.existsSync(p) } catch { ok = false }
    existsCache.set(p, { at: now, ok })
    if (existsCache.size > 200) {
      for (const [k, v] of existsCache) if (now - v.at > 10000) existsCache.delete(k)
    }
    return ok
  }

  /**
   * 让某条路径的 exists 缓存立即作废（t93 实测补上的，别删）。
   *
   * 这个缓存存在的唯一理由是「面板每 80ms 轮询一次列表，不能每条都 stat」，它默认的前提是
   * 「10 秒内的存在性不会变」。而「复制/打开文件时本地实时 stat 判出 missing」恰好是这个前提
   * 被打破的权威信号：文件刚刚不在了。若不作废缓存，壳侧 markMissing 里那次 reload 会拿回
   * 缓存里的 true，把刚标好的「已删除」又覆盖回「打开文件」，行文本要等缓存过期再刷新才变。
   * 实测（t93 修后实例）：删文件后点「复制文件」，提示「文件已不在磁盘上」正确，但行一直是
   * 「打开文件」、也没有「重新下载」按钮；等 10 秒后 exists 变 false，行却仍不刷新（那次 reload 早跑完了）。
   */
  function forgetExists(p) {
    if (!p) return
    existsCache.delete(p)
    // 记录里的 savePath 可能是相对写法或带冗余分隔符，解析后的绝对路径也一并清掉，避免键不一致漏清
    try { existsCache.delete(path.resolve(p)) } catch {}
  }

  /** 只把可结构化克隆的字段发给渲染层，DownloadItem 本身绝对不能塞进去 */
  function publicDownload(d) {
    return {
      id: d.id,
      filename: d.filename,
      url: d.url,
      host: d.host || '',
      state: d.state,
      paused: !!d.paused,
      received: d.received || 0,
      total: d.total || 0,
      savePath: d.savePath || '',
      startedAt: d.startedAt || 0,
      doneAt: d.doneAt || 0,
      fromUrl: d.fromUrl || '',
      note: d.note || '',
      // 引擎任务比 Electron 原生下载多这几个字段（原生那条留默认值）
      engine: d.engine || 'electron',
      speed: d.speed || 0,
      // 停滞时长（t81）：必须透出给渲染层，否则面板 subOf 里的 d.stalledMs 恒 undefined，
      // 算出来的停滞判定到不了界面（首轮实测就是这个现象：raw 里没有该字段、UI 一直不提示）。
      // 不写进 saveHistory：停滞是本次进程的瞬时状态，重启后由 loadHistory 归一化。
      stalledMs: d.stalledMs || 0,
      via: d.via || '',
      // 只有已完成的条目才需要 exists（文件被移走/删除时面板显示「已删除」）
      ...(d.state === 'completed' ? { exists: d.savePath ? fileExists(d.savePath) : true } : {}),
    }
  }

  // ── 速度与停滞采样（t81）──
  // 背景（t78 实证 I-T51-03）：① 速度位置永远空 —— rec.speed 全文件只被赋过 0，面板那行
  // 「· 2.1 MB/秒」从来没出现过；② 服务端发完一部分后停发且不发 FIN 时，面板 60 秒一直显示
  // 「正在下载 1.0 MB / 8.0 MB」，用户分不清「慢」和「卡死」。
  //
  // 为什么这里必须有定时器（别当成「用延时掩盖症状」）：停滞的定义就是「没有新事件」，
  // will-download / updated / done 这些事件源在停滞时一次都不会来（t78 实测停 60 秒零事件），
  // 不靠时钟就永远等不到「已经 N 秒没长」。时间只用来判定「多久没长」，不伪造 received /
  // total、不造进度、不改 state 机（A8）。
  const SPEED_WINDOW_MS = 1000 // 速度采样窗口：1 秒。updated 正常 100-400ms 一次，窗口太短会抖
  const SPEED_MIN_BPS = 1024   // 低于 1 KB/s 不显示速度：抖动出来的「1 B/秒」比空着更迷惑
  const STALL_MS = 12000       // 12 秒无增长判定停滞（取值依据见 reports/ui-fix-downloads-2026-11-21.md）
  const STALL_TICK_MS = 1000   // 巡检节拍：让提示里的「已停滞 N 秒」每秒都对得上
  let stallTimer = null

  /**
   * 采样一次：给每条「正在下载且未暂停」的记录更新 speed（B/s，0 = 不显示）与
   * stalledMs（0 = 正常）。返回是否有字段变化（决定要不要推一次 IPC）。
   * 暂停 / 完成 / 失败 / 中断的条目一律清零：用户主动暂停后停 30 秒是正常的，报停滞就是骚扰。
   */
  function sampleProgress(now = Date.now()) {
    let changed = false
    for (const d of downloads) {
      if (d.state !== 'progressing' || d.paused) {
        if (d.speed || d.stalledMs) { d.speed = 0; d.stalledMs = 0; changed = true }
        continue
      }
      const received = Number(d.received) || 0
      if (!d.sampleAt) {
        // 首帧只立基线：否则新记录一出现就会被算成「已停滞」或「0 B/秒」
        d.sampleAt = now
        d.sampleBytes = received
        d.growAt = now
        continue
      }
      if (received > d.sampleBytes) d.growAt = now
      const dt = now - d.sampleAt
      if (dt >= SPEED_WINDOW_MS) {
        const bps = dt > 0 ? ((received - d.sampleBytes) * 1000) / dt : 0
        const next = bps >= SPEED_MIN_BPS ? Math.round(bps) : 0
        if (next !== d.speed) { d.speed = next; changed = true }
        d.sampleAt = now
        d.sampleBytes = received
      }
      const idle = now - (d.growAt || now)
      const stalled = idle >= STALL_MS ? idle : 0
      // 只在「秒数」变化时标脏：stalledMs 按毫秒算会每秒都不同，
      // 那样面板行标签每秒重建一次（进度条 transform 也跟着丢），没必要。
      if (Math.floor((d.stalledMs || 0) / 1000) !== Math.floor(stalled / 1000)) {
        d.stalledMs = stalled
        changed = true
      }
    }
    return changed
  }

  /**
   * 停滞巡检：只在存在进行中条目时做判定，不产生任何 IO。
   * 定时器 unref —— 别让一个统计用的定时器拖住主进程退出。
   */
  function startStallWatch() {
    if (stallTimer) return
    stallTimer = setInterval(() => {
      if (!downloads.some((d) => d.state === 'progressing')) return
      if (sampleProgress()) pushDownloads()
    }, STALL_TICK_MS)
    if (typeof stallTimer.unref === 'function') stallTimer.unref()
  }

  function emitDownloads() {
    sampleProgress()
    saveHistory()
    const payload = { items: visibleDownloads().map(publicDownload), dir: app.getPath('downloads') }
    const win = getWindow()
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('fxk:downloads', payload) } catch {}
    }
    if (typeof onPush === 'function') {
      try { onPush(payload) } catch {}
    }
  }

  function pushDownloads(immediate = false) {
    if (immediate) {
      if (downloadsTimer) {
        clearTimeout(downloadsTimer)
        downloadsTimer = null
      }
      emitDownloads()
      return
    }
    if (downloadsTimer) return
    downloadsTimer = setTimeout(() => {
      downloadsTimer = null
      emitDownloads()
    }, 80)
  }

  const DOWNLOAD_URL_RE = /(\/File\/DownloadByPath|\/download[\/.]|\/export[\/.]|[?&](download|export|isDownload)=|\.(xlsx|xls|csv|zip|rar|7z|pdf|docx?|pptx?|txt)(\?|#|$))/i

  function isDownloadUrl(url) {
    try {
      const u = new URL(url)
      return DOWNLOAD_URL_RE.test(u.pathname + u.search)
    } catch { return false }
  }

  function uniqueSavePath(dir, filename) {
    const ext = path.extname(filename)
    const base = path.basename(filename, ext) || 'download'
    let p = path.join(dir, filename)
    let i = 1
    while (fs.existsSync(p)) { p = path.join(dir, base + ' (' + i + ')' + ext); i++ }
    return p
  }

  function visibleDownloads() {
    if (scopeKindOf('downloads') !== 'container') return downloads
    const cid = getManager()?.activeId || null
    return cid ? downloads.filter((d) => !d.containerId || d.containerId === cid) : downloads
  }

  /** 只是包一层，保持与本文件其它地方同样的判空口径 */
  function scopeKindOf(key) {
    try {
      const m = getManager()
      const sc = m?.readSettings?.()?.scope || m?.settings?.scope || {}
      return sc[key] === 'container' ? 'container' : 'global'
    } catch { return key === 'downloads' ? 'global' : 'container' }
  }

  function attachDownloads(ses) {
    if (!ses || ses.__fxkDownloadHooked) return
    ses.__fxkDownloadHooked = true
    ses.on('will-download', (event, item, fromWc) => {
      // 记下发起下载的页面：文件名常常是 "download" 这种无语义串，只有来源页 URL 才能定位是谁在偷偷下载
      let fromUrl = ''
      try { fromUrl = fromWc && !fromWc.isDestroyed() ? fromWc.getURL() : '' } catch {}

      // 先把「这次下载是谁发起的」广播出去：临时页签收尾（t140）必须在下载刚到达时就知道。
      // 放在伪下载判定之前 —— 被拦下的伪下载同样意味着那个新页签什么也不会留下，留着就是个空白页。
      if (willDownloadListeners.size) {
        notifyWillDownload({ item, fromWc, url: item.getURL(), filename: item.getFilename(), ses })
      }

      // ── 伪下载拦截 ──
      // 本机端口（QQ 的 127.0.0.1:4310、各类客户端的本地 RPC 口）常回一个没有 Content-Type 的二进制包，
      // Chromium 渲染不了就只能当附件下载，文件名退化成 URL 末段 "download"。
      // 这类请求每重载一次页面就来一次（重启恢复页签、freeze 后 thaw 都算），
      // 除了往下载目录里堆垃圾文件、弹一堆完成提示之外没有任何意义 —— 直接拦掉。
      // 判定：主机是本机 + 文件名没有扩展名 + 体积小（<=8KB 或未知）。
      try {
        const du = new URL(item.getURL())
        const isLocal = /^(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)$/i.test(du.hostname)
        const rawName = item.getFilename() || ''
        const noExt = !/\.[a-z0-9]{1,5}$/i.test(rawName)
        const total = item.getTotalBytes()
        const tiny = total >= 0 && total <= 8192
        if (isLocal && noExt && tiny) {
          event.preventDefault()
          const key = item.getURL()
          const now = Date.now()
          const last = blockedDownloadUrls.get(key) || 0
          console.log('[download] blocked', rawName, '<-', key, '| from', fromUrl || '(?)', '| bytes', total)
          if (now - last > 60000) {
            blockedDownloadUrls.set(key, now)
            // 拦截不弹浮层，而是作为一条记录进「下载」面板：用户点开下载按钮就知道刚才被挡了什么
            downloads.unshift({
              id: 'b_' + (++downloadSeq),
              filename: rawName,
              url: key,
              host: du.host,
              state: 'blocked',
              paused: false,
              received: 0,
              total: total > 0 ? total : 0,
              savePath: '',
              startedAt: now,
              doneAt: now,
              fromUrl,
              note: '回的是数据不是文件，已跳过',
            })
            if (downloads.length > MAX_DOWNLOADS) downloads.length = MAX_DOWNLOADS
            pushDownloads()
          }
          return
        }
      } catch {}
      const rec = {
        id: 'd_' + ++downloadSeq,
        filename: item.getFilename(),
        url: item.getURL(),
        state: 'progressing',
        received: 0,
        total: item.getTotalBytes(),
        savePath: '',
        startedAt: Date.now(),
        host: (() => { try { return new URL(item.getURL()).host } catch { return '' } })(),
        fromUrl,
        paused: false,
        // 归属容器：设置里选「跟随容器」时列表按它过滤（文件仍落同一个下载目录）
        containerId: containerIdOfSession(ses),
      }
      downloadItems.set(rec.id, item)
      try {
        const dir = app.getPath('downloads')
        item.setSavePath(uniqueSavePath(dir, rec.filename || 'download'))
      } catch (e) { console.error('[download] setSavePath', e?.message) }
      rec.savePath = item.getSavePath?.() || ''
      downloads.unshift(rec)
      if (downloads.length > MAX_DOWNLOADS) downloads.length = MAX_DOWNLOADS
      item.on('updated', (_e, state) => {
        rec.state = state
        rec.paused = !!item.isPaused?.()
        rec.received = item.getReceivedBytes()
        rec.total = item.getTotalBytes()
        rec.savePath = item.getSavePath?.() || rec.savePath
        pushDownloads()
      })
      item.once('done', (_e, state) => {
        downloadItems.delete(rec.id)
        rec.paused = false
        rec.state = state
        rec.received = item.getReceivedBytes()
        rec.total = item.getTotalBytes() || rec.received
        rec.savePath = item.getSavePath?.() || rec.savePath
        rec.doneAt = Date.now()
        pushDownloads(true)
        // 不再发 macOS 系统通知（会一直往通知中心堆，还要手动点掉），
        // 结果进「下载」面板 + 顶部提示 + 完成后自动弹出下载浮层。
      })
      pushDownloads(true)
      console.log('[download] start', rec.filename, '<-', rec.url, '| from', fromUrl || '(?)', '| ->', rec.savePath)
    })
  }

  /**
   * 自研下载引擎（2026-11-08 鱼仔：内置网盘直链与下载器）。
   * will-download 只能接「页面自己发起的下载」，粘贴直链、网盘解析出来的链接都没有 DownloadItem，
   * 所以单开一条通道：任务写进同一个 downloads 数组，UI 完全复用下载面板。
   */
  const dlRunner = createTaskRunner({
    getDownloads: () => downloads,
    pushDownloads,
    maxDownloads: MAX_DOWNLOADS,
    getDownloadsDir: () => app.getPath('downloads'),
    uniqueSavePath,
    getConcurrency: () => {
      const m = getManager()
      const n = Number(m?.readSettings?.()?.download?.concurrency)
      return Number.isFinite(n) && n > 0 ? Math.min(16, n) : 6
    },
    log: (...a) => console.log(...a),
  })

  function findRecord(id) { return downloads.find((d) => d.id === id) }

  /** 移除一条记录：先停任务/取消原生下载，再从列表里摘掉（用 splice 保数组引用，引擎那边持有同一份） */
  function removeRecord(id) {
    const it = downloadItems.get(id)
    if (it) { try { it.cancel() } catch {} ; downloadItems.delete(id) }
    else { try { dlRunner.cancel(id) } catch {} } // 引擎任务：移除记录前先停掉在跑的
    const i = downloads.findIndex((d) => d.id === id)
    if (i >= 0) downloads.splice(i, 1)
    pushDownloads(true)
    return true
  }

  function cancelAllNative() {
    for (const [id, it] of downloadItems) { try { it.cancel() } catch {} ; downloadItems.delete(id) }
  }

  /** 清空：mode=finished（默认，只清已完成/失败的记录）/ all（连进行中一起取消） */
  function clear(mode) {
    if (mode === 'all') {
      cancelAllNative()
      for (const d of downloads) {
        if (d.state === 'progressing') { try { dlRunner.cancel(d.id) } catch {} }
      }
      downloads = []
    } else {
      downloads = downloads.filter((d) => d.state === 'progressing')
    }
    pushDownloads(true)
    return true
  }

  /** 下载相关 IPC（原 index.js:1058-1097） */
  function registerIpc() {
    ipcMain.handle('fxk:downloads:list', () => ({ items: visibleDownloads().map(publicDownload), dir: app.getPath('downloads') }))
    ipcMain.handle('fxk:downloads:open', (_e, id) => {
      const d = findRecord(id)
      if (!d?.savePath) return { ok: false, error: '找不到文件路径' }
      if (!fs.existsSync(d.savePath)) {
        forgetExists(d.savePath)
        pushDownloads(true)
        return { ok: false, error: '文件已被移动或删除' }
      }
      shell.showItemInFolder(d.savePath)
      return { ok: true }
    })
    // 直接打开文件（Edge 下载列表里的「打开文件」）
    ipcMain.handle('fxk:downloads:openFile', async (_e, id) => {
      const d = findRecord(id)
      if (!d?.savePath) return { ok: false, error: '找不到文件路径' }
      if (!fs.existsSync(d.savePath)) {
        // 实时 stat 是权威信号：顺手作废 exists 缓存，面板下次刷新才能立刻显示「已删除」
        forgetExists(d.savePath)
        pushDownloads(true)
        return { ok: false, error: '文件已被移动或删除' }
      }
      const err = await shell.openPath(d.savePath)
      return err ? { ok: false, error: err } : { ok: true }
    })
    ipcMain.handle('fxk:downloads:openDir', () => { shell.openPath(app.getPath('downloads')); return true })
    ipcMain.handle('fxk:downloads:pause', (_e, id) => {
      const it = downloadItems.get(id)
      if (!it) return { ok: false, error: '下载已结束或不支持暂停' }
      try {
        it.pause()
        const rec = findRecord(id)
        if (rec) {
          rec.paused = true
          rec.speed = 0
          rec.stalledMs = 0
        }
        pushDownloads(true)
        return { ok: true }
      } catch (e) { return { ok: false, error: e?.message } }
    })
    ipcMain.handle('fxk:downloads:resume', (_e, id) => {
      const it = downloadItems.get(id)
      if (!it) return { ok: false, error: '下载已结束或不支持继续' }
      try {
        it.resume()
        const rec = findRecord(id)
        if (rec) {
          rec.paused = false
          rec.sampleAt = 0
          rec.growAt = Date.now()
        }
        pushDownloads(true)
        return { ok: true }
      } catch (e) { return { ok: false, error: e?.message } }
    })
    ipcMain.handle('fxk:downloads:cancel', (_e, id) => {
      const it = downloadItems.get(id)
      // 引擎任务（粘贴直链 / 网盘 / 视频站）不在 downloadItems 里，交给 runner 取消
      if (!it) {
        const res = dlRunner.cancel(id)
        pushDownloads(true)
        return res
      }
      try {
        it.cancel()
        const rec = findRecord(id)
        if (rec) {
          rec.paused = false
          rec.state = 'cancelled'
          rec.speed = 0
          rec.stalledMs = 0
        }
        pushDownloads(true)
        return { ok: true }
      } catch (e) { return { ok: false, error: e?.message } }
    })
    ipcMain.handle('fxk:downloads:remove', (_e, id) => removeRecord(id))
  }

  startStallWatch()

  return {
    attach: attachDownloads,
    attachDownloads,
    publicDownload,
    pushDownloads,
    isDownloadUrl,
    uniqueSavePath,
    visibleDownloads,
    findRecord,
    removeRecord,
    forgetExists,
    cancelAllNative,
    clear,
    registerIpc,
    items: downloadItems,
    getItem: (id) => downloadItems.get(id),
    runner: dlRunner,
    get dir() { return app.getPath('downloads') },
    get list() { return visibleDownloads() },
  }
}
