export interface TabItem {
  id: string
  url: string
  title?: string
  favicon?: string
  pinned?: boolean
  groupId?: string | null
  zoom?: number
  hasWc?: boolean
  wcId?: number | null
  sleeping?: boolean
}

export interface AgentTabActivity {
  containerId: string
  tabId: string
  actor?: string
  op?: string
  detail?: string
  at?: number
  count?: number
  pinned?: boolean
}

export interface GroupShortcut {
  name: string
  url: string
}

export interface GroupItem {
  id: string
  name: string
  color?: string
  collapsed?: boolean
  ruleId?: string | null
  shortcuts?: GroupShortcut[]
}

export interface ContainerItem {
  id: string
  name: string
  partition: string
  color?: string
  sleeping?: boolean
  /** 容器级代理（F1）：空 = 跟随系统 */
  proxy?: string
  /** 容器级地区环境预设（语言/时区/定位，如 'us-west'）：空 = 跟随系统 */
  region?: string
  /** 一次性临时隔离容器（F2）：不落盘、删即焚 */
  ephemeral?: boolean
  activeTabId?: string | null
  hasCertificate?: boolean
  hasLogin?: boolean
  tabs: TabItem[]
  groups: GroupItem[]
}

export interface DetachedRef {
  id: string
  name: string
}

export interface BrowserState {
  containers: ContainerItem[]
  activeId: string | null
  detachedIds?: string[]
  detached?: DetachedRef[]
}

export interface DownloadItem {
  id: string
  filename: string
  url: string
  host?: string
  savePath?: string
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted' | 'blocked'
  paused?: boolean
  received?: number
  total?: number
  receivedBytes?: number
  totalBytes?: number
  speed?: number
  stalledMs?: number
  startedAt?: number
  doneAt?: number
  finishedAt?: number
  exists?: boolean
  note?: string
  engine?: string
  via?: string
}

export interface FavFolder {
  id: string
  name: string
  parentId?: string | null
}

export interface FavItem {
  id: string
  title: string
  url: string
  favicon?: string
  folderId?: string | null
}

export interface FavSnapshot {
  folders: FavFolder[]
  items: FavItem[]
  containerId?: string | null
}

export interface HistoryItem {
  id: string
  url: string
  title?: string
  visitedAt: number
  containerId?: string
  containerName?: string
}

export interface CredentialEntry {
  id: string
  origin?: string
  host?: string
  url?: string
  username: string
  password?: string
  /** 令牌（仅编辑/新增表单传入；落盘为 tokenEnc 密文，对外只暴露 hasToken） */
  token?: string
  account?: string
  enterprise?: string
  /** 备注名（面板里自定义显示名） */
  label?: string
  mode?: string
  enterpriseAccount?: string
  containerId?: string
  containerName?: string
  hasPassword?: boolean
  hasToken?: boolean
  hits?: number
  manual?: boolean
  createdAt?: number
  updatedAt?: number
  lastUsedAt?: number
  /** update 冲突时后端返回 { ok: false, error } */
  ok?: boolean
  error?: string
}

/** revealToken 的返回结构：empty=true 表示无令牌或旧密文读不出来 */
export interface TokenRevealResult {
  ok: boolean
  id?: string
  token: string
  empty: boolean
  reason?: string
}

export interface UserscriptItem {
  id: string
  name: string
  version?: string
  description?: string
  enabled: boolean
  matches?: string[]
  status?: string
  menus?: string[]
}

export interface WorkspaceSnapshot {
  id: string
  name: string
  updatedAt?: number
  containerCount?: number
  tabCount?: number
}

export interface TrashRecord {
  file: string
  id?: string
  name: string
  at?: number
  deletedAt?: number
  tabs?: number
  groups?: number
  tabCount?: number
}

export interface GroupRule {
  id: string
  name: string
  color?: string
  rules?: string[]
  patterns?: string[]
  shortcuts?: GroupShortcut[]
}

export interface BrowserSettings {
  themeMode?: 'light' | 'dark'
  themeAccent?: string
  showFavBar?: boolean
  stripTitleBadge?: boolean
  googleAuthFirefoxUa?: boolean
  searchEngine?: string
  customSearchEngines?: Array<{
    id: string
    label: string
    short?: string
    color?: string
    urlTemplate: string
    builtin?: boolean
    custom?: boolean
  }>
  groupMode?: 'auto' | 'manual'
  groupRules?: GroupRule[]
  idleMinutes?: number
  parkFreezeSeconds?: number
  keepAlive?: 'smart' | 'all' | 'memory'
  maxLiveViews?: number
  keepRecentTabs?: number
  viewBudget?: number
  memCeilingGB?: number
  mediaPauseOnHide?: boolean
  reviveMap?: Array<{ match: string; url: string }>
  /** 网址智能路由（F1）：按顺序匹配 pattern（逗号分隔的片段），命中就开在目标容器里 */
  containerRoutes?: Array<{ id: string; pattern: string; containerId: string; enabled?: boolean }>
  reviveOnOpen?: boolean
  rememberPasswords?: boolean
  autoLogin?: boolean
  loginSuggest?: boolean
  editorFind?: string
  warmTabs?: boolean
  silentAgent?: boolean
  agentBadgeStyle?: string
  clickRipple?: boolean
  scope?: {
    favorites?: 'container' | 'global'
    history?: 'container' | 'global'
    downloads?: 'container' | 'global'
  }
  downloadsDir?: string
  [key: string]: unknown
}

export interface NativeMenuItem {
  id?: string
  label?: string
  sublabel?: string
  type?: 'normal' | 'separator' | 'checkbox' | 'radio'
  checked?: boolean
  enabled?: boolean
  color?: string
  value?: unknown
  submenu?: NativeMenuItem[]
}

export interface ViewEventPayload {
  tabId: string
  type: string
  payload: Record<string, unknown>
}

export interface PopoverPayload {
  token?: string
  kind: 'downloads' | 'favorites' | 'theme' | 'find' | 'omni' | 'search-engine' | 'group-shortcuts' | 'more-menu' | 'cred-prompt' | 'new-container'
  anchorRect?: { x: number; y: number; width: number; height: number }
  theme?: { mode: 'light' | 'dark'; accent: string }
  focus?: boolean
  mode?: 'full' | 'rect'
  bounds?: { x: number; y: number; width: number; height: number }
  data?: Record<string, unknown>
}

export interface FxkBridge {
  detachedId: string | null
  platform: string
  viewMode: 'view' | 'webview'
  state: () => Promise<BrowserState>
  createContainer: (p: { name?: string; url?: string; proxy?: string; region?: string; ephemeral?: boolean }) => Promise<unknown>
  renameContainer: (id: string, name: string) => Promise<unknown>
  setContainerColor: (id: string, color: string) => Promise<unknown>
  setCertificate: (id: string, certificate: string) => Promise<unknown>
  setContainerProxy: (id: string, proxy: string) => Promise<{ ok?: boolean; id?: string; proxy?: string; error?: string }>
  setContainerRegion: (id: string, region: string) => Promise<{ ok?: boolean; id?: string; region?: string; error?: string }>
  getCertificate: (id: string) => Promise<string>
  removeContainer: (id: string, opts?: Record<string, unknown>) => Promise<{ ok?: boolean; error?: string }>
  containerTrash: () => Promise<TrashRecord[]>
  restoreContainer: (file: string) => Promise<{ ok?: boolean; error?: string }>
  purgeContainer: (file: string) => Promise<{ ok?: boolean; error?: string }>
  sleepContainer: (id: string) => Promise<{ ok?: boolean; error?: string }>
  wakeContainer: (id: string) => Promise<unknown>
  activateContainer: (id: string) => Promise<unknown>
  detachContainer: (id: string, point?: { x: number; y: number }) => Promise<{ ok?: boolean; cancelled?: boolean }>
  dragPreviewStart: (p: { id: string; name: string; color: string; x?: number; y?: number }) => void
  dragPreviewMove: (p: { x?: number; y?: number }) => void
  dragPreviewStop: () => void
  mergeContainer: (id: string) => Promise<{ ok?: boolean }>
  focusDetached: (id: string) => Promise<{ ok?: boolean }>

  newTab: (containerId: string, url?: string, opts?: Record<string, unknown>) => Promise<TabItem | null>
  duplicateTab: (containerId: string, tabId: string) => Promise<unknown>
  closeTab: (containerId: string, tabId: string) => Promise<unknown>
  activateTab: (containerId: string, tabId: string) => Promise<unknown>
  togglePin: (containerId: string, tabId: string) => Promise<unknown>
  createGroup: (containerId: string, name: string, tabId?: string) => Promise<unknown>
  renameGroup: (containerId: string, groupId: string, name: string) => Promise<unknown>
  toggleGroup: (containerId: string, groupId: string) => Promise<unknown>
  deleteGroup: (containerId: string, groupId: string, closeTabs?: boolean) => Promise<unknown>
  moveTabToGroup: (containerId: string, tabId: string, groupId: string | null) => Promise<unknown>
  setGroupColor: (containerId: string, groupId: string, color: string) => Promise<unknown>
  setGroupShortcuts: (containerId: string, groupId: string, list: GroupShortcut[]) => Promise<unknown>

  reorderContainers: (ids: string[]) => Promise<boolean>
  reorderTabs: (
    containerId: string,
    order: Array<{ id: string; groupId: string | null; pinned: boolean }>,
  ) => Promise<{ ok?: boolean; locked?: number } | boolean>
  reorderGroups: (containerId: string, ids: string[]) => Promise<boolean>

  viewCreate: (opts: { tabId: string; containerId: string; partition: string; url: string; zoom?: number | null; borderRadius?: number }) => Promise<{ tabId: string; webContentsId?: number } | null>
  viewBounds: (tabId: string, rect: { x: number; y: number; width: number; height: number; radius?: number }) => void
  viewVisible: (tabId: string, on: boolean) => void
  viewDestroy: (tabId: string) => void
  viewRelease: (tabId: string) => void
  viewReady: () => Promise<boolean>
  viewLoad: (tabId: string, url: string) => void
  viewReload: (tabId: string) => void
  viewFocus: (tabId: string) => void
  viewEval: (tabId: string, code: string, userGesture?: boolean) => Promise<unknown>
  viewStop: (tabId: string) => void
  viewNavState: (tabId: string) => Promise<{ canBack: boolean; canForward: boolean; loading: boolean }>
  viewsHide: (on: boolean) => void
  viewCapture: () => Promise<Array<{ tabId: string; rect: { x: number; y: number; width: number; height: number }; dataUrl: string }>>
  onViewEvent: (cb: (ev: ViewEventPayload) => void) => () => void
  setTabMeta: (tabId: string, patch: Partial<TabItem>) => Promise<unknown>

  sidebarBounds: (rect: { x: number; y: number; width: number; height: number }) => void
  sidebarCollapse: () => void
  sidebarSettings: (patch?: Record<string, unknown>) => Promise<Record<string, unknown>>

  searchUrl: (query: string, containerId?: string, tabId?: string) => Promise<{ url: string | null; engine?: string }>
  goto: (containerId: string, tabId: string, url: string) => Promise<boolean | { ok?: boolean; created?: boolean; routed?: boolean; containerId?: string; reason?: string }>
  back: (containerId: string, tabId: string) => Promise<void>
  forward: (containerId: string, tabId: string) => Promise<void>
  reload: (containerId: string, tabId: string, opts?: { ignoreCache?: boolean }) => Promise<void>
  reloadAll: (containerId: string) => Promise<number>
  dedupeTabs: (containerId: string) => Promise<{ ok?: boolean; closed?: number; error?: string }>
  devtools: (containerId: string, tabId: string) => Promise<void>

  getSettings: () => Promise<BrowserSettings>
  setSettings: (patch: Partial<BrowserSettings>) => Promise<BrowserSettings>
  resetAutoGroup: () => Promise<unknown>

  downloads: () => Promise<{ items: DownloadItem[]; dir?: string } | DownloadItem[]>
  openDownload: (id: string) => Promise<{ ok?: boolean; error?: string } | boolean>
  openDownloadFile: (id: string) => Promise<{ ok?: boolean; error?: string } | boolean>
  openDownloadsDir: () => Promise<unknown>
  clearDownloads: (mode?: string) => Promise<unknown>
  pauseDownload: (id: string) => Promise<{ ok?: boolean; error?: string }>
  resumeDownload: (id: string) => Promise<{ ok?: boolean; error?: string }>
  cancelDownload: (id: string) => Promise<{ ok?: boolean; error?: string }>
  removeDownload: (id: string) => Promise<unknown>
  copyDownloadUrl: (id: string) => Promise<boolean>
  copyDownloadFile: (id: string) => Promise<{ ok: boolean; reason?: string; error?: string }>
  previewDownload: (id: string) => Promise<{ ok: boolean; error?: string }>
  downloadThumb: (id: string) => Promise<{ ok: boolean; dataUrl?: string }>
  dlAdd: (p: { url: string; filename?: string; containerId?: string; engine?: string }) => Promise<{ ok: boolean; error?: string }>
  dlCancel: (id: string) => Promise<unknown>
  dlEngineInfo: () => Promise<{ ytdlpPath: string; ytdlpReady: boolean; ffmpegDir: string; active: number }>
  dlInstallYtdlp: () => Promise<{ ok: boolean; error?: string }>

  us: {
    list: () => Promise<UserscriptItem[]>
    denials: () => Promise<unknown[]>
    info: () => Promise<{ catalog?: Array<{ id: string; name: string; desc: string; url: string }> }>
    installUrl: (p: { url: string }) => Promise<{ ok: boolean; error?: string }>
    installFile: () => Promise<{ ok: boolean; error?: string }>
    toggle: (id: string, on: boolean) => Promise<unknown>
    remove: (id: string) => Promise<unknown>
    runMenu: (scriptId: string, name: string) => Promise<unknown>
    onNotify: (cb: (d: unknown) => void) => () => void
  }

  fav: {
    list: (containerId?: string | null) => Promise<FavSnapshot>
    add: (p: { title: string; url: string; favicon?: string; folderId?: string | null; containerId?: string | null }) => Promise<unknown>
    update: (id: string, patch: { title?: string; folderId?: string | null }) => Promise<unknown>
    remove: (id: string) => Promise<unknown>
    find: (url: string, containerId?: string | null) => Promise<FavItem | null>
    addFolder: (name: string, parentId?: string | null, containerId?: string | null) => Promise<unknown>
    renameFolder: (id: string, name: string) => Promise<unknown>
    removeFolder: (id: string) => Promise<unknown>
    importHtml: (containerId?: string | null) => Promise<{ ok?: boolean; count?: number }>
    exportHtml: (containerId?: string | null) => Promise<{ ok?: boolean }>
    onList: (cb: (d: FavSnapshot) => void) => () => void
  }

  history: {
    list: (p?: { query?: string; limit?: number; containerId?: string | null }) => Promise<{ items: HistoryItem[]; total?: number }>
    remove: (id: string) => Promise<unknown>
    clear: (range?: string, containerId?: string | null) => Promise<unknown>
  }

  cred: {
    resolve: (token: string, action: 'save' | 'never' | 'dismiss') => Promise<unknown>
    list: (opts?: { sitesOnly?: boolean; reveal?: boolean }) => Promise<CredentialEntry[]>
    reveal: (id: string) => Promise<string | null>
    revealToken: (id: string) => Promise<TokenRevealResult>
    save: (p: {
      host: string
      username: string
      password?: string
      token?: string
      label?: string
      enterprise?: string
      account?: string
      mode?: string
      origin?: string
      containerId?: string
      containerName?: string
    }) => Promise<{ ok?: boolean; error?: string; entry?: CredentialEntry }>
    update: (id: string, patch: Partial<CredentialEntry>) => Promise<CredentialEntry | null>
    remove: (id: string) => Promise<boolean>
    setEnterprise: (id: string, name: string) => Promise<unknown>
    autoLoginNow: (tabId: string) => Promise<{ ok?: boolean; reason?: string }>
    containerGet: (containerId: string) => Promise<{ ok?: boolean; entry?: CredentialEntry | null }>
    containerSave: (p: { containerId: string; enterpriseAccount?: string; username: string; password?: string }) => Promise<{ ok?: boolean; error?: string }>
    containerClear: (containerId: string) => Promise<unknown>
    onPrompt: (cb: (p: { token: string; host?: string; username?: string; isUpdate?: boolean }) => void) => () => void
    onAuto: (cb: (p: { message?: string }) => void) => () => void
  }

  gatewayInfo: () => Promise<{ port: number | null; token: string | null }>
  openExternal: (url: string) => Promise<{ ok: boolean }>
  openInSafari: (url: string) => Promise<{ ok: boolean }>
  appInfo: () => Promise<{ name: string; version: string; electron: string; chrome: string; node: string; userData: string }>
  toggleMaximize: () => Promise<boolean>
  zoom: (mode: 'in' | 'out' | 'reset', tabId?: string, from?: string) => Promise<{ ok: boolean; percent?: number }>
  powerStats: () => Promise<{ frozen: string[]; frozenCount: number; savedMB: number; avgMB: number } | null>
  sleepTab: (tabId: string) => Promise<boolean>
  wakeTab: (tabId: string) => Promise<boolean>
  sleepAll: () => Promise<{ frozen: number; loaded: number }>
  wakeAll: () => Promise<number>
  memStats: () => Promise<{ ok: boolean; totalMb?: number; views?: number; system?: { totalMb: number; freeMb: number } }>

  workspace: {
    list: () => Promise<WorkspaceSnapshot[]>
    save: (name: string, id?: string) => Promise<unknown>
    apply: (id: string) => Promise<unknown>
    remove: (id: string) => Promise<unknown>
    rename: (id: string, name: string) => Promise<unknown>
  }

  focusShell: () => Promise<boolean>
  setFindOpen: (open: boolean) => Promise<boolean>
  findRun: (wcId: number, text: string, options?: Record<string, unknown>, tabId?: string) => Promise<unknown>
  findEditor: (wcId: number, text: string, opts?: { forward?: boolean; findNext?: boolean }, tabId?: string) => Promise<{ ok?: boolean; kind?: string; matches?: number; index?: number }>
  findEditorList: (wcId: number, text: string, limit?: number, tabId?: string) => Promise<{ ok?: boolean; hits?: Array<{ line: number; col: number; text: string; len: number }>; total?: number }>
  findEditorGoto: (wcId: number, line: number, col: number, len: number, tabId?: string) => Promise<unknown>
  findStop: (wcId: number, action?: string, tabId?: string) => Promise<unknown>

  onOpenSettings: (cb: () => void) => () => void
  onCloseTabShortcut: (cb: (p: { containerId: string; tabId: string }) => void) => () => void
  onZoomHint: (cb: (p: { percent: number; tabId: string | null }) => void) => () => void
  onAppShortcut: (cb: (p: { name: string }) => void) => () => void
  onFindResult: (cb: (p: { id?: number; result?: { activeMatchOrdinal?: number; matches?: number }; activeMatchOrdinal?: number; matches?: number }) => void) => () => void
  onViewRecycle: (cb: (tabId: string) => void) => () => void
  onDetachShot: (cb: (dataUrl: string) => void) => () => void
  onState: (cb: (s: BrowserState) => void) => () => void
  onSettings: (cb: (cfg: BrowserSettings) => void) => () => void
  agentActivity: () => Promise<{ containers?: Record<string, unknown>; tabs?: Record<string, AgentTabActivity> }>
  /** 轻预览浮窗（F4）：opts 可给 url / partition / containerId / tabId */
  glance: {
    open: (opts: { url: string; partition?: string; containerId?: string; tabId?: string }) => Promise<{ ok: boolean; url?: string; reused?: boolean; error?: string }>
    close: () => Promise<{ ok: boolean }>
    promote: () => Promise<{ ok: boolean; tabId?: string | null; containerId?: string | null; url?: string; error?: string }>
  }
  /** 智能体运行态（F6） */
  agent: {
    ops: (n?: number) => Promise<Array<Record<string, unknown>>>
    status: () => Promise<{ online: boolean; port: number | null; paused: boolean; activeContainers: number }>
    setPaused: (paused: boolean) => Promise<{ online: boolean; port: number | null; paused: boolean; activeContainers: number }>
  }
  onAgentActivity: (cb: (p: { containers?: Record<string, unknown>; tabs?: Record<string, AgentTabActivity> }) => void) => () => void
  onEnsureView: (cb: (p: { tabId: string; containerId?: string; partition?: string; url?: string; zoom?: number | null }) => void) => () => void
  onGateway: (cb: (g: { port: number | null; token: string | null }) => void) => () => void
  onDownloads: (cb: (d: DownloadItem[]) => void) => () => void
  onDownloadDone: (cb: (p: DownloadItem) => void) => () => void

  popupMenu: (items: NativeMenuItem[], pos?: { x?: number; y?: number }) => Promise<{ id: string; value?: unknown } | null>
  popover: {
    open: (opts: PopoverPayload) => Promise<boolean>
    update: (opts: Partial<PopoverPayload>) => void
    close: (reason?: string) => void
    onClosed: (cb: (p: { token?: string; reason?: string }) => void) => () => void
    onAction: (cb: (p: { type: string; payload: Record<string, unknown> }) => void) => () => void
  }
}

declare global {
  interface Window {
    fxk: FxkBridge
    fxkPopover?: {
      close: (reason?: string) => void
      action: (type: string, payload?: Record<string, unknown>) => void
      onShow: (cb: (p: PopoverPayload) => void) => () => void
      onUpdate: (cb: (p: Partial<PopoverPayload>) => void) => () => void
      onHide: (cb: () => void) => () => void
    }
  }
}
