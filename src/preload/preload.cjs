const { contextBridge, ipcRenderer } = require('electron')

/** 统一订阅封装：既兼容旧版忽略返回值，也支持 React useEffect 清理退订 */
function sub (channel, cb) {
  if (typeof cb !== 'function') return () => {}
  const fn = (_e, ...args) => {
    try { cb(...args) } catch (e) { console.error('[preload] ' + channel + ' handler failed', e) }
  }
  ipcRenderer.on(channel, fn)
  return () => ipcRenderer.removeListener(channel, fn)
}

// 独立窗口：主进程 loadFile 时带 ?detached=<容器 id>。这个窗口只渲染那一个容器，
// 切页签不能改主窗口的「当前容器」（keepActive），否则主窗口界面会跟着跳。
// 两条路都试：主进程用 additionalArguments 传 --fxk-detached=<id>（最可靠，
// preload 执行时 location 有时还是 about:blank），退路才是 URL 上的 ?detached=
const DETACHED_CID = (() => {
  try {
    const hit = (process.argv || []).find((a) => a.startsWith('--fxk-detached='))
    if (hit) return hit.slice('--fxk-detached='.length) || null
  } catch {}
  try { return new URLSearchParams(location.search).get('detached') || null } catch { return null }
})()

contextBridge.exposeInMainWorld('fxk', {
  // 渲染层据此决定要不要隐藏容器栏 / 只显示一个容器
  detachedId: DETACHED_CID,
  // 渲染层据此做 Windows/mac 的界面微调（顶栏留白、快捷键文案）
  platform: process.platform,
  // 页面承载方式：'view' = 主进程 WebContentsView（默认新路径）；
  // 'webview' = 旧的 <webview> 元素（环境变量 FXK_VIEWS=webview 时回退，用于对比/排障）
  // 阶段 2 起独立窗口也走 'view'：那里的页面同样是主进程建的 WebContentsView，
  // 只是被挂在独立窗口的 contentView 上（拖出/收回搬的是同一个 webContents，零重载）。
  viewMode: (String(process.env.FXK_VIEWS || '').toLowerCase() === 'webview') ? 'webview' : 'view',
  state: () => ipcRenderer.invoke('fxk:state'),

  createContainer: (p) => ipcRenderer.invoke('fxk:container:create', p),
  renameContainer: (id, name) => ipcRenderer.invoke('fxk:container:rename', { id, name }),
  setContainerColor: (id, color) => ipcRenderer.invoke('fxk:container:setColor', { id, color }),
  setCertificate: (id, certificate) => ipcRenderer.invoke('fxk:container:setCert', { id, certificate }),
  // 容器级代理（F1）：'' / null = 跟随系统；改了会就地重建该容器的会话
  setContainerProxy: (id, proxy) => ipcRenderer.invoke('fxk:container:setProxy', { id, proxy }),
  // 容器级地区环境预设（如 'us-west'）：'' = 恢复跟随系统
  setContainerRegion: (id, region) => ipcRenderer.invoke('fxk:container:setRegion', { id, region }),
  getCertificate: (id) => ipcRenderer.invoke('fxk:container:getCert', id),
  removeContainer: (id, opts) => ipcRenderer.invoke('fxk:container:remove', id, opts),
  containerTrash: () => ipcRenderer.invoke('fxk:container:trash'),
  restoreContainer: (file) => ipcRenderer.invoke('fxk:container:restoreTrash', file),
  // 彻底删除一条回收站记录（t146）：主进程会校验来源（只认壳窗口），非壳调用回 { ok:false, error:'forbidden' }
  purgeContainer: (file) => ipcRenderer.invoke('fxk:container:purgeTrash', file),
  sleepContainer: (id) => ipcRenderer.invoke('fxk:container:sleep', id),
  wakeContainer: (id) => ipcRenderer.invoke('fxk:container:wake', id),
  activateContainer: (id) => ipcRenderer.invoke('fxk:container:activate', { id, keepActive: !!DETACHED_CID }),
  // 把容器拖出 / 右键「在新窗口打开」→ 独立窗口（point = 落点的屏幕坐标，可不传）
  detachContainer: (id, point) => ipcRenderer.invoke('fxk:container:detach', { id, point }),
  dragPreviewStart: (p) => ipcRenderer.send('fxk:container:dragPreviewStart', p),
  dragPreviewMove: (p) => ipcRenderer.send('fxk:container:dragPreviewMove', p),
  dragPreviewStop: () => ipcRenderer.send('fxk:container:dragPreviewStop'),
  // 拖动容器时整窗缩略卡用的当前画面（抓不到就返回 { ok:false }，卡片走渐变兜底）
  containerShot: (id) => ipcRenderer.invoke('fxk:container:shot', { id }),
  mergeContainer: (id) => ipcRenderer.invoke('fxk:container:merge', { id }),
  // 点主窗口里那颗灰态「已拖出」胶囊：把对应的独立窗口提到前台
  focusDetached: (id) => ipcRenderer.invoke('fxk:container:focus', { id }),

  newTab: (containerId, url, opts) => ipcRenderer.invoke('fxk:tab:create', { containerId, url, opts }),
  duplicateTab: (containerId, tabId) => ipcRenderer.invoke('fxk:tab:duplicate', { containerId, tabId }),
  closeTab: (containerId, tabId) => ipcRenderer.invoke('fxk:tab:close', { containerId, tabId }),
  activateTab: (containerId, tabId) => ipcRenderer.invoke('fxk:tab:activate', { containerId, tabId, keepActive: !!DETACHED_CID }),
  // ---------------- 页面承载（主进程 WebContentsView） ----------------
  // 建一个页面视图：partition 必须来自容器（不同账套/登录态不能串）
  viewCreate: (opts) => ipcRenderer.invoke('fxk:views:create', opts),
  viewBounds: (tabId, rect) => ipcRenderer.send('fxk:views:bounds', { tabId, rect }),
  viewVisible: (tabId, on) => ipcRenderer.send('fxk:views:visible', { tabId, on }),
  viewDestroy: (tabId) => ipcRenderer.send('fxk:views:destroy', { tabId }),
  // 壳放手：这个壳不再持有该视图，但**不要销毁**（页面正挂在别的窗口上活着，比如被拖出）
  viewRelease: (tabId) => ipcRenderer.send('fxk:views:release', { tabId }),
  // 独立窗口的壳布局完成后报到：主进程这时才把已有视图挂过来（太早挂会被窗口首帧盖掉）
  viewReady: () => ipcRenderer.invoke('fxk:views:ready'),
  viewLoad: (tabId, url) => ipcRenderer.send('fxk:views:load', { tabId, url }),
  viewReload: (tabId) => ipcRenderer.send('fxk:views:reload', { tabId }),
  viewFocus: (tabId) => ipcRenderer.send('fxk:views:focus', { tabId }),
  // 页面内取数（图标兜底探测等）与页内查找：都转发到主进程的 webContents 上
  viewEval: (tabId, code, userGesture) => ipcRenderer.invoke('fxk:views:eval', { tabId, code, userGesture: !!userGesture }),
  viewFind: (tabId, text, opts) => ipcRenderer.send('fxk:views:find', { tabId, text, opts: opts || null }),
  viewStopFind: (tabId, action) => ipcRenderer.send('fxk:views:stopfind', { tabId, action: action || 'clearSelection' }),
  // 壳打开浮层（设置/模态/拖动预览/查找栏/右键菜单）时让原生层整层让位
  viewsHide: (on) => ipcRenderer.send('fxk:views:hide', { on: !!on }),
  // 冻结网页画面（网页是原生层，壳自己的 capturePage 截不到）
  viewCapture: () => ipcRenderer.invoke('fxk:views:capture'),
  // 中止加载（t49 S10）：刷新按钮在加载中变"停止"，点了就调这里。页面层没有能中止自己的手段。
  viewStop: (tabId) => ipcRenderer.send('fxk:views:stop', { tabId }),
  // 导航可用态（t49 S09）：后退/前进按钮的 disabled 依据。
  // 返回 { canBack, canForward, loading }；页签不存在或已销毁时三个都是 false。
  viewNavState: (tabId) => ipcRenderer.invoke('fxk:views:navstate', { tabId }),
  // 点外点击转发（t54）：把「关掉非模态面板的那一次点击」以**真实输入事件**打进页面。
  // 为什么不让壳自己 dispatchEvent：那是合成事件（isTrusted=false），拖拽选区 / 右键 / 部分 canvas
  // 与安全敏感按钮都不认。主进程用 wc.sendInputEvent 走 Chromium 输入管线，页面侧 isTrusted=true。
  // 参数：tabId 必须是**当前活动页签**；x/y 是该视图自己的坐标（壳按 .page-view 的 rect 换算）。
  // 返回 { ok, tabId, mapped } 或 { ok:false, reason }；ok=false 时调用方降级成合成事件。
  forwardClick: (tabId, x, y) => ipcRenderer.invoke('fxk:views:clickforward', { tabId, x, y }),
  // 分相注入（t54）：拖拽要按下 / 移动 / 抬起分开发，一次性 click 会把拖拽截断成同点单击。
  // 壳只用它发第一下 'down' 并据返回值决定是否降级；后续的 move/up 由浮层自己发
  // （浮层在壳关掉面板后拿不到壳的 token，但 Chromium 的鼠标捕获仍把 move/up 派发给它）。
  forwardPointer: (tabId, x, y, phase) => ipcRenderer.invoke('fxk:views:pointer', { tabId, x, y, phase }),
  // 右侧栏（共享登录态侧栏）的占位矩形：主进程靠它摆图标条与面板
  sidebarBounds: (rect) => ipcRenderer.send('fxk:sidebar:bounds', rect),
  sidebarCollapse: () => ipcRenderer.send('fxk:sidebar:collapse'),
  sidebarSettings: (patch) => ipcRenderer.invoke('fxk:sb:settings', patch || {}),
  // 页面事件（标题/图标/导航/加载状态/ipc-message）由主进程广播，壳按 tabId 分发
  onViewEvent: (cb) => sub('fxk:view:event', cb),
  registerWebview: (tabId, webContentsId) => ipcRenderer.invoke('fxk:webview:register', { tabId, webContentsId }),
  // 带上 webContentsId：容器被拖进独立窗口后，旧窗口回收视图不能把新窗口刚注册的映射删掉
  forgetWebview: (tabId, webContentsId) => ipcRenderer.invoke('fxk:webview:forget', { tabId, webContentsId }),
  setTabMeta: (tabId, patch) => ipcRenderer.invoke('fxk:tab:meta', { tabId, patch }),
  setViewRect: (tabId, rect) => ipcRenderer.invoke('fxk:view:rect', { tabId, rect }),
  // 让某个 webview 强制重绘：停放（opacity:0）后重新显示的 guest 有时不重新光栅化，
  // 表现是白屏、切一下页签才出画面
  invalidateView: (wcId) => ipcRenderer.invoke('fxk:view:invalidate', wcId),
  memStats: () => ipcRenderer.invoke('fxk:mem:stats'),
  // 页签进/出后台：让主进程暂停/恢复页面里的音视频（切走自动暂停、切回接着播，消爆音）
  parkTab: (tabId, on) => ipcRenderer.invoke('fxk:tab:park', { tabId, on }),

  togglePin: (containerId, tabId) => ipcRenderer.invoke('fxk:tab:pin', { containerId, tabId }),
  createGroup: (containerId, name, tabId) => ipcRenderer.invoke('fxk:group:create', { containerId, name, tabId }),
  renameGroup: (containerId, groupId, name) => ipcRenderer.invoke('fxk:group:rename', { containerId, groupId, name }),
  toggleGroup: (containerId, groupId) => ipcRenderer.invoke('fxk:group:toggle', { containerId, groupId }),
  deleteGroup: (containerId, groupId, closeTabs) => ipcRenderer.invoke('fxk:group:delete', { containerId, groupId, closeTabs }),
  moveTabToGroup: (containerId, tabId, groupId) => ipcRenderer.invoke('fxk:tab:moveGroup', { containerId, tabId, groupId }),
  setGroupColor: (containerId, groupId, color) => ipcRenderer.invoke('fxk:group:color', { containerId, groupId, color }),
  setGroupShortcuts: (containerId, groupId, list) => ipcRenderer.invoke('fxk:group:shortcuts', { containerId, groupId, list }),

  reorderContainers: (ids) => ipcRenderer.invoke('fxk:containers:reorder', ids),
  reorderTabs: (containerId, order) => ipcRenderer.invoke('fxk:tabs:reorder', { containerId, order }),
  reorderGroups: (containerId, ids) => ipcRenderer.invoke('fxk:groups:reorder', { containerId, ids }),

  searchUrl: (query, containerId, tabId) => ipcRenderer.invoke('fxk:search:url', { query, containerId, tabId }),
  goto: (containerId, tabId, url) => ipcRenderer.invoke('fxk:tab:goto', { containerId, tabId, url }),
  back: (containerId, tabId) => ipcRenderer.invoke('fxk:tab:back', { containerId, tabId }),
  forward: (containerId, tabId) => ipcRenderer.invoke('fxk:tab:forward', { containerId, tabId }),
  // opts.ignoreCache=true 是硬刷新（t49 S12 的 ⌘⇧R）：主进程改走 reloadIgnoringCache()
  reload: (containerId, tabId, opts) => ipcRenderer.invoke('fxk:tab:reload', { containerId, tabId }, opts || {}),
  reloadAll: (containerId) => ipcRenderer.invoke('fxk:tabs:reloadAll', containerId),
  // 同一容器内重复网址去重（F1）：关掉重复页签，只留最早那个
  dedupeTabs: (containerId) => ipcRenderer.invoke('fxk:tabs:dedupe', containerId),
  devtools: (containerId, tabId) => ipcRenderer.invoke('fxk:tab:devtools', { containerId, tabId }),

  getSettings: () => ipcRenderer.invoke('fxk:settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('fxk:settings:set', patch),
  resetAutoGroup: () => ipcRenderer.invoke('fxk:autoGroup:reset'),

  downloads: () => ipcRenderer.invoke('fxk:downloads:list'),
  openDownload: (id) => ipcRenderer.invoke('fxk:downloads:open', id),
  openDownloadFile: (id) => ipcRenderer.invoke('fxk:downloads:openFile', id),
  openDownloadsDir: () => ipcRenderer.invoke('fxk:downloads:openDir'),
  clearDownloads: (mode) => ipcRenderer.invoke('fxk:downloads:clear', mode),
  pauseDownload: (id) => ipcRenderer.invoke('fxk:downloads:pause', id),
  resumeDownload: (id) => ipcRenderer.invoke('fxk:downloads:resume', id),
  cancelDownload: (id) => ipcRenderer.invoke('fxk:downloads:cancel', id),
  removeDownload: (id) => ipcRenderer.invoke('fxk:downloads:remove', id),
  copyDownloadUrl: (id) => ipcRenderer.invoke('fxk:downloads:copyUrl', id),
  // 复制文件本身（«class furl» 文件引用，粘贴到访达/微信/邮件能直接得到文件）
  copyDownloadFile: (id) => ipcRenderer.invoke('fxk:downloads:copyFile', id),
  previewDownload: (id) => ipcRenderer.invoke('fxk:downloads:preview', id),
  downloadThumb: (id) => ipcRenderer.invoke('fxk:downloads:thumb', id),
  // 自研下载引擎：粘贴直链 / 视频站 / 网盘直链（没有 DownloadItem 可接的那类）
  dlAdd: (p) => ipcRenderer.invoke('fxk:dl:add', p),
  dlCancel: (id) => ipcRenderer.invoke('fxk:dl:cancel', id),
  dlEngineInfo: () => ipcRenderer.invoke('fxk:dl:engineInfo'),
  dlInstallYtdlp: () => ipcRenderer.invoke('fxk:dl:installYtdlp'),

  // 内置用户脚本宿主（油猴运行时）
  us: {
    list: () => ipcRenderer.invoke('fxk:us:list'),
    // t131 A4：最近被拦截的跨站请求（设置页「用户脚本」区显示原因与修法）
    denials: () => ipcRenderer.invoke('fxk:us:denials'),
    info: () => ipcRenderer.invoke('fxk:us:info'),
    installUrl: (p) => ipcRenderer.invoke('fxk:us:installUrl', p),
    installFile: () => ipcRenderer.invoke('fxk:us:installFile'),
    toggle: (id, on) => ipcRenderer.invoke('fxk:us:toggle', { id, on }),
    remove: (id) => ipcRenderer.invoke('fxk:us:remove', { id }),
    runMenu: (scriptId, name) => ipcRenderer.invoke('fxk:us:runMenu', { scriptId, name }),
    onNotify: (cb) => sub('fxk:us:notify', cb),
  },

  // 轻预览浮窗（F4）：链接看两眼不开页签；promote = 回到容器里开真页签
  glance: {
    open: (opts) => ipcRenderer.invoke('fxk:glance:open', opts),
    close: () => ipcRenderer.invoke('fxk:glance:close'),
    promote: () => ipcRenderer.invoke('fxk:glance:promote'),
  },

  // 智能体运行态（F6）：近期操作 / 在线与暂停状态 / 接管开关
  agent: {
    ops: (n) => ipcRenderer.invoke('fxk:agent:ops', n),
    status: () => ipcRenderer.invoke('fxk:agent:status'),
    setPaused: (paused) => ipcRenderer.invoke('fxk:agent:pause', !!paused),
  },

  // 收藏夹（跨容器共享）
  fav: {
    list: (containerId) => ipcRenderer.invoke('fxk:fav:list', containerId),
    add: (p) => ipcRenderer.invoke('fxk:fav:add', p),
    update: (id, patch) => ipcRenderer.invoke('fxk:fav:update', { id, patch }),
    remove: (id) => ipcRenderer.invoke('fxk:fav:remove', id),
    find: (url, containerId) => ipcRenderer.invoke('fxk:fav:find', { url, containerId }),
    addFolder: (name, parentId, containerId) => ipcRenderer.invoke('fxk:fav:addFolder', { name, parentId, containerId }),
    renameFolder: (id, name) => ipcRenderer.invoke('fxk:fav:renameFolder', { id, name }),
    removeFolder: (id) => ipcRenderer.invoke('fxk:fav:removeFolder', id),
    importHtml: (containerId) => ipcRenderer.invoke('fxk:fav:import', containerId),
    exportHtml: (containerId) => ipcRenderer.invoke('fxk:fav:export', containerId),
    onList: (cb) => sub('fxk:favs', cb),
  },

  // 浏览历史
  history: {
    list: (p) => ipcRenderer.invoke('fxk:history:list', p),
    remove: (id) => ipcRenderer.invoke('fxk:history:remove', id),
    clear: (range, containerId) => ipcRenderer.invoke('fxk:history:clear', { range, containerId }),
    visit: (p) => ipcRenderer.invoke('fxk:history:visit', p),
  },

  // 账号密码记忆 / 纷享自动登录
  cred: {
    capturePreloadUrl: () => ipcRenderer.invoke('fxk:cred:preload-url'),
    resolve: (token, action) => ipcRenderer.invoke('fxk:cred:resolve', { token, action }),
    list: (opts) => ipcRenderer.invoke('fxk:cred:list', opts || {}),
    reveal: (id) => ipcRenderer.invoke('fxk:cred:reveal', id),
    revealToken: (id) => ipcRenderer.invoke('fxk:cred:reveal-token', id),
    save: (payload) => ipcRenderer.invoke('fxk:cred:save', payload || {}),
    update: (id, patch) => ipcRenderer.invoke('fxk:cred:update', { id, patch }),
    remove: (id) => ipcRenderer.invoke('fxk:cred:remove', id),
    setEnterprise: (id, name) => ipcRenderer.invoke('fxk:cred:setEnterprise', { id, name }),
    autoLoginNow: (tabId) => ipcRenderer.invoke('fxk:cred:autologin', tabId),
    containerGet: (containerId) => ipcRenderer.invoke('fxk:cred:container-get', containerId),
    containerSave: (payload) => ipcRenderer.invoke('fxk:cred:container-save', payload),
    containerClear: (containerId) => ipcRenderer.invoke('fxk:cred:container-clear', containerId),
    onPrompt: (cb) => sub('fxk:cred:prompt', cb),
    onAuto: (cb) => sub('fxk:cred:auto', cb),
  },

  gatewayInfo: () => ipcRenderer.invoke('fxk:gatewayInfo'),
  openExternal: (url) => ipcRenderer.invoke('fxk:openExternal', url),
  openInSafari: (url) => ipcRenderer.invoke('fxk:openInSafari', url),
  appInfo: () => ipcRenderer.invoke('fxk:appInfo'),
  onOpenSettings: (cb) => sub('fxk:open-settings', cb),
  onCloseTabShortcut: (cb) => sub('fxk:shortcut:close-tab', cb),
  toggleMaximize: () => ipcRenderer.invoke('fxk:window:toggleMaximize'),
  freezeFrame: () => ipcRenderer.invoke('fxk:freeze-frame'),
  // 页面缩放（Cmd/Ctrl +/-/0），主进程接管后回传百分比给壳显示提示
  zoom: (mode, tabId, from) => ipcRenderer.invoke('fxk:zoom', { mode, tabId, from }),
  onZoomHint: (cb) => sub('fxk:zoom-hint', cb),
  powerStats: () => ipcRenderer.invoke('fxk:power:stats'),
  powerSweep: () => ipcRenderer.invoke('fxk:power:sweep'),
  // 睡眠标签页（冻结渲染进程，省内存；定时按 idleMinutes 自动发生）
  sleepTab: (tabId) => ipcRenderer.invoke('fxk:power:freeze', tabId),
  wakeTab: (tabId) => ipcRenderer.invoke('fxk:power:wake', tabId),
  sleepAll: () => ipcRenderer.invoke('fxk:power:freezeAll'),
  wakeAll: () => ipcRenderer.invoke('fxk:power:wakeAll'),
  setIdleMinutes: (min) => ipcRenderer.invoke('fxk:power:setIdleMinutes', min),

  // 工作区：命名快照，一键整套切换容器 + 分组 + 页签布局
  workspace: {
    list: () => ipcRenderer.invoke('fxk:workspace:list'),
    save: (name, id) => ipcRenderer.invoke('fxk:workspace:save', { name, id }),
    apply: (id) => ipcRenderer.invoke('fxk:workspace:apply', id),
    remove: (id) => ipcRenderer.invoke('fxk:workspace:remove', id),
    rename: (id, name) => ipcRenderer.invoke('fxk:workspace:rename', { id, name }),
  },
  onAppShortcut: (cb) => sub('fxk:shortcut:app', cb),
  focusShell: () => ipcRenderer.invoke('fxk:shell:focus'),
  setFindOpen: (open) => ipcRenderer.invoke('fxk:find:state', { open }),
  // 页内查找：由主进程对 guest webContents 执行（webview 元素上收不到 found-in-page）
  findRun: (wcId, text, options) => ipcRenderer.invoke('fxk:find:run', { wcId, text, options }),
  findEditor: (wcId, text, opts) => ipcRenderer.invoke('fxk:find:editor', { wcId, text, forward: opts && opts.forward, findNext: opts && opts.findNext }),
  findEditorList: (wcId, text, limit) => ipcRenderer.invoke('fxk:find:editorList', { wcId, text, limit }),
  findEditorGoto: (wcId, line, col, len) => ipcRenderer.invoke('fxk:find:editorGoto', { wcId, line, col, len }),
  findStop: (wcId, action) => ipcRenderer.invoke('fxk:find:stop', { wcId, action }),
  onFindResult: (cb) => sub('fxk:find-result', cb),
  // 主进程判定某个页签的视图可以回收了（冻结太久没人看）→ 渲染层拆掉 webview
  onViewRecycle: (cb) => sub('fxk:view:recycle', cb),
  // 独立窗口的占位快照：拖出瞬间的页面画面，真页面加载完就撤掉
  onDetachShot: (cb) => sub('fxk:detach-shot', cb),
  onState: (cb) => sub('fxk:state', cb),
  onSettings: (cb) => sub('fxk:settings', cb),
  agentActivity: () => ipcRenderer.invoke('fxk:agent:activity'),
  onAgentActivity: (cb) => sub('fxk:agent-activity', cb),
  onAgentBadge: (cb) => sub('fxk:agent-badge', cb),
  onEnsureView: (cb) => sub('fxk:ensure-view', cb),
  onGateway: (cb) => {
    const fn = (_e, g) => cb(g)
    ipcRenderer.on('fxk:gateway', fn)
    return () => ipcRenderer.removeListener('fxk:gateway', fn)
  },
  onDownloads: (cb) => {
    const fn = (_e, d) => cb(d)
    ipcRenderer.on('fxk:downloads', fn)
    return () => ipcRenderer.removeListener('fxk:downloads', fn)
  },
  onDownloadDone: (cb) => {
    const fn = (_e, p) => cb(p)
    ipcRenderer.on('fxk:download:done', fn)
    return () => ipcRenderer.removeListener('fxk:download:done', fn)
  },
  // 原生系统右键菜单（v2）：零遮挡、零焦点冲突
  popupMenu: (items, pos) => ipcRenderer.invoke('fxk:menu:popup', { items, ...(pos || {}) }),
  // 轻量原生浮层宿主（v2）：独立透明 WebContentsView 渲染 React 浮层，替代 DOM 镜像克隆
  popover: {
    open: (opts) => ipcRenderer.invoke('fxk:popover:open', opts || {}),
    update: (opts) => ipcRenderer.send('fxk:popover:update', opts || {}),
    close: (reason) => ipcRenderer.send('fxk:popover:close', { reason: reason || 'shell' }),
    onClosed: (cb) => {
      const fn = (_e, p) => cb(p)
      ipcRenderer.on('fxk:popover:closed', fn)
      return () => ipcRenderer.removeListener('fxk:popover:closed', fn)
    },
    onAction: (cb) => {
      const fn = (_e, p) => cb(p)
      ipcRenderer.on('fxk:popover:action', fn)
      return () => ipcRenderer.removeListener('fxk:popover:action', fn)
    },
  },
})
