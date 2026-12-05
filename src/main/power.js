import { webContents } from 'electron'
import { withInternalDebugger } from './agent/auto-detect.js'

/**
 * 资源管理：后台页签先「停放」（节流 + 静音暂停播放），停放满 15 秒再冻结渲染进程。
 *
 * 2026-11-21 鱼仔：「抖音这种就是在后台就静音暂停，点开就恢复」。原来的实现只有一条路径——
 * 闲置 idleMinutes（默认 5 分钟才冻结，UI 却显示 30 分钟），切走的页签在这 5 分钟里照旧 60fps 跑、
 * 照旧出声；而 view-host.js 又把 backgroundThrottling 设成 false（当年为抖音后台播放刻意关的节流），
 * 于是「切走」这个动作在资源层面等于什么都没做（实测后台 6 秒 tick 增量 +121）。
 *
 * 现在把「不可见」与「闲置」拆成两条独立路径，共用同一套 frozen 集合与 thaw/guardBlank 兜底：
 *   ① 停放 park：页面一变成不可见就立刻做——backgroundThrottling=true（rAF 停、setInterval 压到 1s）
 *      + 通知上层静音并暂停在播媒体。媒体细节（怎么暂停、怎么记位置、怎么不爆音）由
 *      media-control.js 负责，这里只发 onParkChange 事件，power.js 不碰 DOM。
 *   ② 冻结 freeze：停放满 parkFreezeMs（默认 15 秒）才 Page.setWebLifecycleState('frozen')。
 *      留这 15 秒是因为「切走又马上切回」很常见，冻结/解冻要重排整页，代价远高于节流。
 *   ③ 老路径（闲置 idleMinutes 冻结核）保留：它管的是「从没显示过」或者「停放记录丢了」的页签。
 *
 * 为什么不动 view-host.js 的 backgroundThrottling 默认值：那是 Agent 通道的性能前提
 * （Agent 在后台页签点一下要等页面自己的 rAF/timer 跑起来），全局改成 true 会让 Agent 全面变慢。
 * 节流改成「停放时开、解除停放时关」，只在人看不见的时候生效。
 *
 * 2026-10-31 修「长时间闲置后右侧网页白屏、点得动但画面不动」：
 *  ① 任何容器「当前选中的页签」永不冻结（切容器零风险）；
 *  ② thaw 失败或冻结超过 HARD_RESET_MS 后恢复时，强制 reload 兜底（等价于「重启就好」）；
 *  ③ repaint 里额外强制抓一帧（Page.captureScreenshot 丢弃结果），逼合成器重建图层——
 *     长时间不显示后 GPU 纹理被回收，单纯 invalidate 不出帧，用户看到的就是白底。
 */

const IDLE_MS = 30 * 60 * 1000
const SWEEP_MS = 30 * 1000
// 冻结超过这个时长，恢复时直接重载页面（等价于用户手动重启那个页签）。
// 可用 FXK_HARD_RESET_MS 覆盖，方便自动化测试这条兜底链路。
const HARD_RESET_MS = Number(process.env.FXK_HARD_RESET_MS) || 10 * 60 * 1000
// 冻结超过这个时长还没人回来看 → 直接销毁视图，把渲染进程还给系统。
// 2026-11-19 鱼仔：MangoDisk 里内存一直 89%，因为冻结只停 JS/定时器，
// 进程还在、RSS 一点不降（实测每个 100~400MB 原样挂着）。
// 只有销毁 webview 才是真释放；下次点回来重新加载即可（此时页面至少闲置十分钟了）。
const RELEASE_MS = Number(process.env.FXK_RELEASE_MS) || 15 * 60 * 1000
// 单个隐藏渲染进程超过这个水位（MB）视为严重泄漏，强制回收（哪怕它是某容器的选中页签）
const SINGLE_TAB_LIMIT_MB = Number(process.env.FXK_SINGLE_TAB_LIMIT_MB) || 1024
// keepAlive='all' 模式下的极端泄漏兜底水位（MB）
const ALL_MODE_LEAK_LIMIT_MB = Number(process.env.FXK_ALL_MODE_LEAK_LIMIT_MB) || 1536
// 停放多久之后冻结。单独一个数字而不复用 idleMinutes：鱼仔要的是「切走就停」，
// 而 idleMinutes 是「闲置多久清理内存」，两个语义不同，不能共用同一个数字。
// 2026-11-30 鱼仔：「页面切走十几秒就销毁了」——15 秒冻结太激进（SPA 冻结后恢复要重排整页，
// 部分站点还会丢掉滚动位置/表单态），默认改成 120 秒；设置面板仍可调（3~600 秒）。
const PARK_FREEZE_MS = 120 * 1000
// 刚切走的后台页签回收宽限期：这段时间内还被看过的页面，内存/视图数超限时也不回收。
// 2026-11-30 根因：sweep 每 30 秒一轮，keepAlive=memory 时 cap=maxLiveViews（默认 6），
// 而实际开了 8 个容器必然超限；旧逻辑按 touched / 内存大小直接 drop，没有任何时间门槛，
// 于是刚切走的页签下一轮就被拆视图，切回来等于重新打开（滚动位置、填了一半的表单全丢）。
const RECYCLE_GRACE_MS = Number(process.env.FXK_RECYCLE_GRACE_MS) || 90 * 1000
// 冻结时长不足这个值时，唤醒不再跑白屏哨兵（guardBlank 判定全白会 reload 整页）。
// 短冻（一两分钟以内）纹理通常还在，为了「可能白屏」去重载一个活页面，代价远大于收益。
const BLANK_GUARD_MIN_MS = 60 * 1000

export function createPowerManager(manager, {
  idleMs = IDLE_MS,
  sweepMs = SWEEP_MS,
  log = console.log,
  onRecycle = null,      // (tabId) => void：冻结太久，渲染层该把这个 webview 拆了
  onParkChange = null,   // (tabId, parked) => void：页签被停放/解除停放，上层据此静音+暂停媒体
  isFreezeBlocked = null, // () => string：非空表示全局禁止冻结（正在下载等），返回值用于日志
  getMemoryStats = null, // () => Promise<{ ok, totalMb, system, pidToMb }>：真实内存采样（含 macOS 压缩内存）
  getLiveViews = null,   // () => Array<{ tabId, containerId, pid, visible }>：当前存活的 WebContentsView 列表
  parkFreezeMs = PARK_FREEZE_MS,
} = {}) {
  const frozen = new Set()
  const frozenAt = new Map()
  const lastTouch = new Map()
  // tabId -> { at, why, audible }：已停放（不可见且已节流）的后台页签。
  // at 是「第一次变成不可见的时间」，冻结计时从它算起——不能每次 sweep 都刷新，否则永远到不了 15 秒。
  const parked = new Map()
  let timer = null
  let budgetRunning = false
  let idleMsCur = idleMs
  let hardResetMsCur = HARD_RESET_MS
  let releaseMsCur = RELEASE_MS
  let parkFreezeMsCur = parkFreezeMs

  const touch = (tabId) => { if (tabId) lastTouch.set(tabId, Date.now()) }

  function touchAll() {
    const now = Date.now()
    for (const c of manager.items.values()) for (const t of c.tabs.values()) lastTouch.set(t.id, now)
  }

  function wcOf(tabId) {
    const id = manager.webContentsIdOf?.(tabId)
    if (!id) return null
    const wc = webContents.fromId(id)
    return wc && !wc.isDestroyed() ? wc : null
  }

  async function send(wc, method, params) {
    if (!wc || wc.isDestroyed?.()) return null
    return await withInternalDebugger(wc, async () => {
      try {
        if (!wc.debugger.isAttached()) {
          wc.__fxkPowerAttachedDebugger = true
          try {
            wc.debugger.attach('1.3')
          } catch (e) {
            wc.__fxkPowerAttachedDebugger = false
            throw e
          }
        }
        return await wc.debugger.sendCommand(method, params)
      } catch {
        return null
      }
    })
  }

  /** 逼合成器真出一帧（结果丢弃）。长时间深度闲置后 GPU 纹理被回收，只有抓帧能让它重建。 */
  function forceFrame(wc) {
    try { send(wc, 'Page.captureScreenshot', { format: 'jpeg', quality: 20 }) } catch {}
  }

  /** 强制合成器重建一帧：冻结/停放恢复后画面停在旧帧或白屏时用 */
  function repaint(wc) {
    try { wc.setBackgroundThrottling?.(false) } catch {}
    try { wc.invalidate?.() } catch {}
    send(wc, 'Page.bringToFront', {})
    forceFrame(wc)
  }

  const visibleTabId = () => {
    const c = manager.get?.(manager.activeId)
    return c?.activeTabId || null
  }

  /** 所有容器各自选中的页签：这些可能被用户一键切过去，永不冻结 */
  function selectedTabs() {
    const keep = new Set()
    for (const c of manager.items.values()) if (c.activeTabId) keep.add(c.activeTabId)
    return keep
  }

  /**
   * 这个页签现在能不能冻结。返回空串=可以冻结，非空=原因（只节流不冻结）。
   * 两道白名单：
   *  ① Agent 正在操作这个容器（manager.agentActiveOf 有记录且带了本页签）：冻结会让 Agent 的
   *     等待/取数超时，而它本来就只要几秒，冻它得不偿失；
   *  ② 上层给的全局白名单（正在下载）：下载走的是 Electron 会话而不是页面定时器，冻结页面
   *     理论上也不影响，但下载中的页面往往还在写文件/弹状态，保守起见整段不冻。
   */
  function freezeBlockedFor(container, tabId) {
    try {
      const act = manager.agentActiveOf?.(container?.id)
      if (act && act.active !== false) {
        const tabs = act.tabs || []
        if (!tabs.length || tabs.includes(tabId)) return 'agent'
      }
    } catch {}
    try {
      const why = isFreezeBlocked ? isFreezeBlocked() : ''
      if (why) return String(why)
    } catch {}
    return ''
  }

  /**
   * 停放：页签变成不可见时立刻调用（切页签 / 切容器 / 视图被隐藏 / 窗口最小化）。
   * 只做立刻能回退的两件事：压掉渲染频率 + 让上层静音暂停；不冻结（冻结要等 parkFreezeMs）。
   */
  function park(tabId, why = 'hidden') {
    if (!tabId) return false
    if (frozen.has(tabId)) return false   // 已冻结：解冻时会重新走一遍可见性判定，不用再标停放
    if (parked.has(tabId)) return false   // 已停放：保留首次时间，冻结计时不能被重复调用推后
    const wc = wcOf(tabId)
    // 停放这一刻有没有在出声。有声的页签（音乐/视频）整段停放期间都不冻结：
    // 冻结会中断解码器，切回来要重新缓冲甚至从头播——鱼仔要的是「点开就恢复」。
    // 代价是这类页签长时间后台不释放内存，但同一时刻通常只有一两个，可以接受。
    let audible = false
    try { audible = !!wc?.isCurrentlyAudible?.() } catch { audible = false }
    parked.set(tabId, { at: Date.now(), why, audible })
    // backgroundThrottling=true 是「页面不可见时才节流」的开关：WebContentsView 被 setVisible(false) 后
    // Chromium 认为 widget hidden，这个开关一开就立刻生效（rAF 停、timer 压到 1s），不需要等冻结。
    try { wc?.setBackgroundThrottling?.(true) } catch {}
    try { onParkChange?.(tabId, true) } catch (e) { log('[power] park handler failed', e && e.message) }
    log('[power] park', tabId, why, audible ? '(audible)' : '')
    return true
  }

  /**
   * 解除停放：页签重新可见，或 Agent 要操作它。
   * 顺序：先解节流 → 再恢复媒体 → 需要时解冻 → 最后才刷新画面。
   * 反过来的话用户会先看到一帧被节流的旧画面再跳变（0.5.30 白屏就是这类顺序问题）。
   * media=false 只给 Agent 路径用：只恢复性能，不解除静音、不自动播放（否则 Agent 在后台点一下抖音就出声）。
   */
  function unpark(tabId, { force = false, media = true } = {}) {
    if (!tabId) return false
    const rec = parked.get(tabId)
    if (rec) parked.delete(tabId)
    const wc = wcOf(tabId)
    try { wc?.setBackgroundThrottling?.(false) } catch {}
    if (media && rec) {
      try { onParkChange?.(tabId, false) } catch (e) { log('[power] unpark handler failed', e && e.message) }
    }
    if (frozen.has(tabId)) { void thaw(tabId, { force }); return true }
    if (rec || force) repaint(wc)
    return true
  }

  function freeze(tabId, reason = 'idle') {
    if (frozen.has(tabId)) return false
    const wc = wcOf(tabId)
    if (!wc) return false
    // 加载中不冻结：旧代码在这里 wc.stop()，会把还没加载完的页面直接打断，
    // 切回来看到的是半截页面（或一直转圈的白屏）。等它加载完，下一轮 sweep 再冻。
    if (wc.isLoading()) return false
    frozen.add(tabId)
    frozenAt.set(tabId, Date.now())
    try { wc.setBackgroundThrottling?.(true) } catch {}
    send(wc, 'Page.setWebLifecycleState', { state: 'frozen' })
    log('[power] freeze', tabId, reason)
    return true
  }

  /**
   * 唤醒页签。force=true 表示这次唤醒是「要展示给人看」（点页签 / 切容器 / 窗口回前台）：
   * 长时间冻结过的页面直接重载，避免合成层纹理已丢、恢复成白屏。
   */
  async function thaw(tabId, { force = false } = {}) {
    touch(tabId)
    if (!frozen.has(tabId)) {
      if (force) refresh(tabId)
      return false
    }
    const wc = wcOf(tabId)
    if (!wc) { frozen.delete(tabId); frozenAt.delete(tabId); return false }
    const idleFor = Date.now() - (frozenAt.get(tabId) || 0)
    let ok = false
    for (let i = 0; i < 3 && !ok; i++) {
      ok = !!(await send(wc, 'Page.setWebLifecycleState', { state: 'active' }))
      if (!ok) await new Promise((r) => setTimeout(r, 80))
    }
    // 只有确认恢复成功才把它从冻结集合里摘掉，否则下次还会再试
    if (ok) { frozen.delete(tabId); frozenAt.delete(tabId) }
    repaint(wc)
    // 短冻不跑白屏哨兵：冻结不足 BLANK_GUARD_MIN_MS 时纹理一般还在，
    // 为了「可能白屏」去 reload 一个活页面会把滚动位置与未提交表单冲掉（鱼仔 2026-11-30 反馈的「销毁」）。
    if (force && idleFor >= BLANK_GUARD_MIN_MS) setTimeout(() => { void guardBlank(tabId) }, 900)
    // 2026-11-11 鱼仔需求 3：冻结超过 10 分钟就 reload 会把没提交的订单/写了一半的代码全冲掉。
    // 现在只有「唤醒命令彻底失败」才重载；合成层失效由后面的 guardBlank 白屏哨兵兜底
    // （真的白屏才 reload，画面还在就绝不动页面）。
    const needReload = force && !ok
    if (needReload) {
      setTimeout(() => {
        try {
          if (wc.isDestroyed() || wc.isLoading() !== false) return
          const mapped = manager.reviveUrlFor?.(wc.getURL())
          if (mapped) wc.loadURL(mapped); else wc.reload()
        } catch {}
      }, 700)
      log('[power] thaw', tabId, 'reload (resume failed after', Math.round(idleFor / 1000) + 's frozen)')
      return ok
    }
    log('[power] thaw', tabId, ok ? '' : '(lifecycle resume failed, repaint only)')
    return ok
  }

  /**
   * 白屏哨兵：唤醒后抓一帧自己看——如果画面几乎全白、但页面 DOM 里明明有文字，
   * 说明合成层没恢复（用户看到的就是白底），直接重载兜底。
   * 只在 force 唤醒路径上跑，成本约 200~600ms，采样 1/37 像素。
   */
  async function guardBlank(tabId, { reload = true } = {}) {
    const wc = wcOf(tabId)
    if (!wc || wc.isDestroyed()) return null
    try {
      if (wc.isLoading()) return null
      const img = await wc.capturePage()
      if (!img || img.isEmpty()) return null
      const { width, height } = img.getSize()
      const bmp = img.toBitmap()
      const step = 4 * 37
      let white = 0, total = 0
      for (let i = 0; i + 3 < bmp.length; i += step) {
        total++
        if (bmp[i] > 244 && bmp[i + 1] > 244 && bmp[i + 2] > 244) white++
      }
      const ratio = total ? white / total : 0
      const blank = ratio > 0.98
      log('[power] guard', tabId, 'white=' + ratio.toFixed(3), sizeText(width, height), blank ? 'BLANK' : '')
      if (!blank) return { white: ratio, reloaded: false }
      const hasText = await wc.executeJavaScript(
        '(() => { const t = (document.body && document.body.innerText || "").replace(/\s+/g, ""); return t.length > 40 })()'
      ).catch(() => false)
      if (hasText && reload) {
        log('[power] guard', tabId, 'DOM 有内容但画面全白 → reload')
        try {
          const mapped = manager.reviveUrlFor?.(wc.getURL())
          if (mapped) wc.loadURL(mapped); else wc.reload()
        } catch {}
        return { white: ratio, reloaded: true }
      }
      return { white: ratio, reloaded: false }
    } catch {
      return null
    }
  }

  const sizeText = (w, h) => w + 'x' + h

  function refresh(tabId) {
    const wc = wcOf(tabId)
    if (!wc) return false
    repaint(wc)
    return true
  }

  /** 窗口重新回前台时用：把当前容器的可见页签强刷一次 */
  function refreshVisible() {
    const id = visibleTabId()
    return id ? refresh(id) : false
  }

  function forget(tabId) {
    frozen.delete(tabId)
    frozenAt.delete(tabId)
    lastTouch.delete(tabId)
    parked.delete(tabId)
  }

  /** 同步唤醒：给 driver.resolve 这类同步路径用，CDP 命令会排在后续调用之前执行 */
  function wake(tabId) {
    touch(tabId)
    // Agent 要在后台动这个页签：先解掉节流（否则页面自己的 setTimeout/rAF 被压到 1s，
    // Agent 点完等不到 DOM 更新），但不解除静音与暂停——后台出声会打扰用户。
    try { wcOf(tabId)?.setBackgroundThrottling?.(false) } catch {}
    if (frozen.has(tabId)) void thaw(tabId)
  }

  function sweep() {
    const now = Date.now()
    // 清理已关闭页签留下的残留记录（否则 frozen 集合会越滚越大）
    const alive = new Set()
    for (const c of manager.items.values()) for (const t of c.tabs.values()) alive.add(t.id)
    for (const id of [...frozen]) if (!alive.has(id)) { frozen.delete(id); frozenAt.delete(id) }
    for (const id of [...frozenAt.keys()]) if (!alive.has(id)) frozenAt.delete(id)
    for (const id of [...lastTouch.keys()]) if (!alive.has(id)) lastTouch.delete(id)
    for (const id of [...parked.keys()]) if (!alive.has(id)) parked.delete(id)
    const keep = selectedTabs()
    const visible = visibleTabId()
    let n = 0
    for (const c of manager.items.values()) {
      for (const t of c.tabs.values()) {
        if (t.id === visible) {
          // 自我修复：可见却没解除停放（渲染层漏发事件 / 窗口刚回前台 / 视图被重新挂上）→ 这里补上。
          // sweep 是 30 秒一次的兜底，真正及时的是 views:visible 事件，两条路都留。
          if (parked.has(t.id)) unpark(t.id, { force: true })
          touch(t.id)
          continue
        }
        // 后台页签：先停放。切页签那一刻渲染层会发 views:visible，已经即时调用过一次，
        // 这里是兜底，也覆盖「从没显示过」「窗口最小化」这类没有渲染层事件的场景。
        if (!parked.has(t.id) && !frozen.has(t.id)) park(t.id, 'sweep')
        const rec = parked.get(t.id)
        if (rec) {
          // 节流可能被 repaint/Agent 唤醒临时解除过，这里重新压回去（否则后台又变回 60fps）
          try {
            const wc = wcOf(t.id)
            if (wc && wc.getBackgroundThrottling?.() === false) wc.setBackgroundThrottling(true)
          } catch {}
        }
        // 这里不再用 keep（各容器的 activeTabId）兜住冻结：切到另一个容器后，旧容器的活动页签
        // 如果永远不冻结，「切容器」这个最常见场景就永远释放不了内存（t35 实测撞到：parked 正常，
        // 但 keep 里有它 → 永远不冻结）。切回是安全的——views:visible → unpark → thaw，
        // 冻结不 reload，DOM 与滚动位置都保留（park-probe P7 实测 boot 不变、scrollY 保留）。
        // keep 只留给下面的 onRecycle（15 分钟才销毁视图），那里保守一点。
        if (frozen.has(t.id)) continue
        if (rec) {
          if (rec.audible) continue                        // 停放时在出声：整段不冻结，见 park() 注释
          if (freezeBlockedFor(c, t.id)) continue           // 下载中 / Agent 正在操作：只节流
          if (now - rec.at >= parkFreezeMsCur) { if (freeze(t.id, 'parked')) n++ }
          continue
        }
        // 老路径：没有任何停放记录的闲置页签，仍按 idleMinutes 处理
        const last = lastTouch.get(t.id) || 0
        if (now - last >= idleMsCur) { if (freeze(t.id, 'idle')) n++ }
      }
    }
    // 冻结很久都没人回来看 → 通知渲染层销毁 webview，真正释放内存。
    // 冻结 ≠ 省内存：进程还活着，只有拆掉视图才会还回去。
    // 其它容器的选中页签（keep）给 2 倍宽限期（默认 30 分钟），超时同样回收，避免后台容器挂满 40 小时吃空内存。
    if (onRecycle) {
      for (const [id, at] of [...frozenAt]) {
        if (!frozen.has(id)) { frozenAt.delete(id); continue }
        if (id === visible) continue
        const limit = keep.has(id) ? releaseMsCur * 2 : releaseMsCur
        if (now - at < limit) continue
        recycleTab(id, keep.has(id) ? 'frozen-selected' : 'frozen-idle')
      }
      // 异步执行真实内存水位 + 视图上限守护（不阻塞 sweep 主流程）
      void enforceMemoryBudget()
    }
    return n
  }

  function recycleTab (id, reason = 'idle', mb = 0) {
    frozen.delete(id)
    frozenAt.delete(id)
    lastTouch.delete(id)
    parked.delete(id)
    try {
      onRecycle?.(id)
      log('[power] recycle', id, reason, mb ? mb + 'MB' : '')
    } catch (e) {
      log('[power] recycle failed', e && e.message)
    }
  }

  /**
   * 主进程统一内存与视图上限守护（同时覆盖 v2 React UI 与 v1 壳）：
   *  1) 单页签严重泄漏保护：任意不可见渲染进程 >= 1024MB（keepAlive=all 时 1536MB）直接回收；
   *  2) liteMode：非当前容器的隐藏视图停放满 60 秒后回收（保留 dirty/pinned）；
   *  3) maxLiveViews：按设置收紧后台存活视图数量；
   *  4) memCeilingGB：按 macOS 真实 phys_footprint（含压缩内存）对比上限，超限时优先回收最吃内存的后台页签
   *     （包括其它容器的选中页签），彻底解决 workingSetSize 失真导致飙到 7GB+ 的问题。
   */
  async function enforceMemoryBudget () {
    if (!onRecycle || !getLiveViews || !getMemoryStats || budgetRunning) return
    budgetRunning = true
    try {
      const live = getLiveViews() || []
      if (live.length <= 1) return
      const settings = manager.readSettings?.() || {}
      const keepAlive = settings.keepAlive || 'smart'
      const maxLiveViews = Math.max(2, Number(settings.maxLiveViews) || 6)
      const keepRecentTabs = Math.max(2, Number(settings.keepRecentTabs) || 8)
      const liteMode = !!settings.liteMode
      const ceilingMb = Math.round((Number(settings.memCeilingGB) || 3) * 1024)

      const stats = await getMemoryStats()
      if (!stats || !stats.ok) return

      const visible = visibleTabId()
      const keep = selectedTabs()
      const now = Date.now()
      const tabMeta = new Map()
      for (const c of manager.items.values()) {
        for (const t of c.tabs.values()) tabMeta.set(t.id, { container: c, tab: t })
      }

      const recycled = new Set()
      const candidates = []
      for (const v of live) {
        if (!v || !v.tabId) continue
        if (v.visible || v.tabId === visible) continue
        const meta = tabMeta.get(v.tabId)
        if (meta && freezeBlockedFor(meta.container, v.tabId)) continue
        const mb = (v.pid && stats.pidToMb?.get(v.pid)) || 0
        const touched = lastTouch.get(v.tabId) || 0
        const parkRec = parked.get(v.tabId)
        const lastSeen = Math.max(parkRec ? parkRec.at : 0, touched)
        candidates.push({
          tabId: v.tabId,
          containerId: v.containerId || meta?.container?.id || '',
          mb,
          touched,
          pinned: !!meta?.tab?.pinned,
          dirty: !!meta?.tab?.dirty,
          selected: keep.has(v.tabId),
          hiddenFor: parkRec ? (now - parkRec.at) : (touched ? now - touched : 0),
          // 刚切走（RECYCLE_GRACE_MS 内还被看过）的页签不参与按时间/内存排序的回收：
          // 否则「切走 → 30 秒一轮 sweep → 视图被拆 → 切回来重新加载」就是用户感知到的「销毁」。
          // 从没显示过的页签 lastSeen=0，不算 recent，仍然优先回收。
          recent: lastSeen > 0 && now - lastSeen < RECYCLE_GRACE_MS,
        })
      }
      if (!candidates.length) return

      let estTotalMb = stats.totalMb || 0
      let liveCount = live.length
      const drop = (c, reason) => {
        if (recycled.has(c.tabId)) return
        recycled.add(c.tabId)
        liveCount--
        estTotalMb = Math.max(0, estTotalMb - Math.max(c.mb, 90))
        recycleTab(c.tabId, reason, c.mb)
      }

      // 1) 单页签严重泄漏硬兜底（如单个页面涨到 2.5GB）
      const singleLimit = keepAlive === 'all' ? ALL_MODE_LEAK_LIMIT_MB : SINGLE_TAB_LIMIT_MB
      for (const c of candidates) {
        if (c.mb >= singleLimit) drop(c, 'single-tab-leak')
      }
      if (keepAlive === 'all') return

      // 2) 省内存模式：回收非当前容器的隐藏视图（满 60 秒且非脏/非固定）
      if (liteMode) {
        const curCid = manager.activeId
        for (const c of candidates) {
          if (recycled.has(c.tabId)) continue
          if (c.containerId && c.containerId !== curCid && !c.pinned && !c.dirty && !c.recent && c.hiddenFor >= 60_000) {
            drop(c, 'lite-mode')
          }
        }
      }

      // 3) 存活视图数量上限（maxLiveViews）
      // 2026-11-30：memory 模式的 cap 过去只取 maxLiveViews（默认 6），与本函数上方注释写的
      // 「按 maxLiveViews 的 2 倍兜底回收」不一致 —— 开 7 个以上视图就每 30 秒杀一轮，
      // 用户感知就是「切走一会儿回来页面被重置」。两种模式统一按 2 倍 / keepRecentTabs 取大者，
      // 区别只保留在下面的 dirty 页签豁免（smart 豁免、memory 不豁免）。
      const cap = Math.max(maxLiveViews * 2, keepRecentTabs)
      if (liveCount > cap) {
        const byOldest = candidates
          .filter((c) => !recycled.has(c.tabId) && !c.pinned && !c.selected && !c.recent && (keepAlive !== 'smart' || !c.dirty))
          .sort((a, b) => a.touched - b.touched)
        for (const c of byOldest) {
          if (liveCount <= cap) break
          drop(c, 'view-cap')
        }
      }

      // 4) 真实内存硬上限（含 macOS 压缩内存）或整机吃紧：按单进程占用从大到小回收（含后台容器选中页签）
      const sys = stats.system || null
      const sysTight = !!(sys && sys.totalMb > 0 && (
        sys.freeMb / sys.totalMb < 0.10 ||
        (sys.swapTotalMb > 0 && (sys.swapTotalMb - sys.swapFreeMb) / sys.swapTotalMb > 0.65)
      ))
      if (estTotalMb > ceilingMb || (sysTight && estTotalMb > Math.round(ceilingMb * 0.75))) {
        const targetMb = sysTight ? Math.round(ceilingMb * 0.75) : ceilingMb
        // 优先收非固定、非脏页签；按内存从大到小、同内存按最久未用排序。
        // 刚切走的（recent）必须排除：内存吃紧时按「谁最大杀谁」会优先命中刚打开的大页面
        // （列表页/后台），这是「切走十几秒就销毁」最直接的触发路径。
        const heavy = candidates
          .filter((c) => !recycled.has(c.tabId) && !c.pinned && !c.recent)
          .sort((a, b) => (a.dirty - b.dirty) || (b.mb - a.mb) || (a.touched - b.touched))
        for (const c of heavy) {
          if (estTotalMb <= targetMb) break
          drop(c, sysTight ? 'sys-tight' : 'mem-ceiling')
        }
      }
    } catch (e) {
      log('[power] memory budget failed', e && e.message)
    } finally {
      budgetRunning = false
    }
  }

  function stats() {
    const all = []
    for (const c of manager.items.values()) for (const t of c.tabs.values()) all.push(t.id)
    return {
      idleMs: idleMsCur,
      parkFreezeMs: parkFreezeMsCur,
      frozen: [...frozen],
      parked: [...parked.keys()],
      parkedInfo: [...parked.entries()].map(([id, r]) => ({ id, why: r.why, audible: r.audible, parkedFor: Date.now() - r.at })),
      awake: all.filter((id) => !frozen.has(id)),
      frozenCount: frozen.size,
      parkedCount: parked.size,
      total: all.length,
    }
  }

  function start() {
    if (timer) return
    timer = setInterval(() => { try { sweep() } catch (e) { log('[power] sweep failed', e && e.message) } }, sweepMs)
    timer.unref?.()
    // 启动时把当前不可见的页签都记一次时间，避免它们立刻被判为闲置
    touchAll()
  }

  function stop() { if (timer) { clearInterval(timer); timer = null } }

  return {
    touch, touchAll, wake, thaw, freeze, refresh, refreshVisible, guardBlank, forget, sweep, stats, start, stop,
    park, unpark, enforceMemoryBudget,
    isFrozen: (id) => frozen.has(id),
    isParked: (id) => parked.has(id),
    setIdleMs: (ms) => { idleMsCur = Number(ms) || idleMs },
    setHardResetMs: (ms) => { hardResetMsCur = Number(ms) || HARD_RESET_MS },
    getHardResetMs: () => hardResetMsCur,
    setReleaseMs: (ms) => { releaseMsCur = Number(ms) || RELEASE_MS },
    getReleaseMs: () => releaseMsCur,
    getIdleMs: () => idleMsCur,
    setParkFreezeMs: (ms) => { parkFreezeMsCur = Number(ms) > 0 ? Number(ms) : PARK_FREEZE_MS },
    getParkFreezeMs: () => parkFreezeMsCur,
  }
}

export const POWER_IDLE_MS = IDLE_MS
export const POWER_PARK_FREEZE_MS = PARK_FREEZE_MS
