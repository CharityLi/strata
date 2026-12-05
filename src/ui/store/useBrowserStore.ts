import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentTabActivity,
  BrowserSettings,
  BrowserState,
  ContainerItem,
  DownloadItem,
  FavItem,
  FavSnapshot,
  PopoverPayload,
  TabItem,
} from '../types/fxk'
import { applyThemeToDoc, isGenericFxTitle, looksLikeUrl, normalizeInputUrl } from '../constants/themes'
import { getRegionProfile } from '../../shared/region-profiles.js'

export type ModalKind =
  | null
  | 'settings'
  | 'history'
  | 'palette'
  | 'credentials'
  | 'new-container'
  | 'container-auth'
  | 'fav-edit'
  | 'agent-drawer'

export interface PendingNavState {
  tabId: string
  url: string
  displayText: string
  startedAt: number
}

export interface PasskeyBannerState {
  kind: 'passkey' | 'passkey-hang' | 'google'
  tabId: string
  url: string
}

const GOOGLE_BLOCK_URL = /^https?:\/\/accounts\.google\.com(?:\.[a-z]{2,3})?\/[^#]*\b(?:rejected|deniedsigninrejected)\b/i

export interface CredPromptState {
  token: string
  host?: string
  username?: string
  isUpdate?: boolean
}

export interface PromptDialogState {
  title: string
  placeholder?: string
  initialValue?: string
  confirmLabel?: string
  onSubmit: (value: string) => void | Promise<void>
}

const SIDEBAR_W_KEY = 'strata.sidebar.width'

function readSavedSidebarWidth (): number {
  try {
    const v = Number(localStorage.getItem(SIDEBAR_W_KEY))
    if (Number.isFinite(v) && v >= 168 && v <= 380) return v
  } catch {}
  return 226
}

export function useBrowserStore () {
  const [state, setState] = useState<BrowserState>({ containers: [], activeId: null })
  const [settings, setSettings] = useState<BrowserSettings>({})
  const [favorites, setFavorites] = useState<FavSnapshot>({ folders: [], items: [] })
  const [downloads, setDownloads] = useState<DownloadItem[]>([])
  const [gatewayOnline, setGatewayOnline] = useState(false)
  const [loadingTabs, setLoadingTabs] = useState<Set<string>>(() => new Set())
  const [frozenTabs, setFrozenTabs] = useState<Set<string>>(() => new Set())
  // 已卸载页签：主进程因内存/视图上限把 webContents 拆了（fxk:view:recycle）。
  // 这类页签和「休眠（冻结）」不是一回事——冻结的页面还在内存里，卸载的必须重新加载。
  // 前端过去完全不记这个状态，用户只能点开才发现要重新拉一遍；现在留一个集合给侧栏画标识。
  const [recycledTabs, setRecycledTabs] = useState<Set<string>>(() => new Set())
  const [sleepSavedMB, setSleepSavedMB] = useState(0)
  const [navState, setNavState] = useState({ canBack: false, canForward: false, loading: false })
  const [pendingNav, setPendingNav] = useState<PendingNavState | null>(null)
  const [viewSyncTick, setViewSyncTick] = useState(0)
  const [agentContainers, setAgentContainers] = useState<Set<string>>(() => new Set())
  const [agentTabs, setAgentTabs] = useState<Set<string>>(() => new Set())
  const [agentTabDetails, setAgentTabDetails] = useState<Record<string, AgentTabActivity>>({})
  const [agentPaused, setAgentPaused] = useState(false)

  const [sidebarVisible, setSidebarVisible] = useState(true)
  const [sidebarRail, setSidebarRail] = useState(false)
  const [sidebarWidth, setSidebarWidthState] = useState<number>(readSavedSidebarWidth)
  const [splitTabId, setSplitTabId] = useState<string | null>(null)
  const [splitRatio, setSplitRatio] = useState(0.5)
  const [modal, setModal] = useState<ModalKind>(null)
  const [settingsInitialTab, setSettingsInitialTab] = useState<string | null>(null)
  const [modalContainer, setModalContainer] = useState<ContainerItem | null>(null)
  const [editingFav, setEditingFav] = useState<FavItem | null>(null)
  const [promptDialog, setPromptDialog] = useState<PromptDialogState | null>(null)
  const [toastMsg, setToastMsg] = useState<string | null>(null)
  const [zoomHint, setZoomHint] = useState<number | null>(null)
  const [passkeyBanner, setPasskeyBanner] = useState<PasskeyBannerState | null>(null)
  const [credPrompt, setCredPrompt] = useState<CredPromptState | null>(null)
  const [freezeShots, setFreezeShots] = useState<Array<{ tabId: string; rect: { x: number; y: number; width: number; height: number }; dataUrl: string }>>([])
  const [openPopoverKind, setOpenPopoverKind] = useState<string | null>(null)
  const [dlPulseKey, setDlPulseKey] = useState(0)

  const toastTimer = useRef<number | null>(null)
  const zoomTimer = useRef<number | null>(null)
  const closedStack = useRef<Array<{ containerId: string; url: string }>>([])
  const createdViews = useRef<Set<string>>(new Set())
  const stateRef = useRef<BrowserState>(state)
  stateRef.current = state
  const activeTabIdRef = useRef<string | null>(null)
  const dismissedGoogleUrl = useRef<string>('')
  const omniRef = useRef<HTMLInputElement | null>(null)
  const dlBtnRef = useRef<HTMLButtonElement | null>(null)
  const dlStateMapRef = useRef<Map<string, string>>(new Map())
  const dlHydratedRef = useRef(false)
  const modalRef = useRef<ModalKind>(modal)
  modalRef.current = modal
  const openPopoverKindRef = useRef<string | null>(openPopoverKind)
  openPopoverKindRef.current = openPopoverKind
  const openPopoverRef = useRef<((kind: PopoverPayload['kind'], anchorEl?: HTMLElement | null, data?: Record<string, unknown>, opts?: { focus?: boolean; force?: boolean; mode?: 'full' | 'rect'; bounds?: { x: number; y: number; width: number; height: number } }) => Promise<void>) | null>(null)

  const setSidebarWidth = useCallback((w: number) => {
    const clamped = Math.max(168, Math.min(380, Math.round(w)))
    setSidebarWidthState(clamped)
    try { localStorage.setItem(SIDEBAR_W_KEY, String(clamped)) } catch {}
  }, [])

  const showToast = useCallback((msg: string, ms = 2200) => {
    setToastMsg(msg)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToastMsg(null), ms)
  }, [])

  const toggleAgentPaused = useCallback(async () => {
    const next = !agentPaused
    try {
      const st = await window.fxk.agent.setPaused(next)
      setAgentPaused(!!st?.paused)
      showToast(st?.paused ? '已暂停：外部 Agent 写操作将被拦截' : '已恢复：Agent 操作恢复放行')
    } catch {
      showToast('切换暂停状态失败')
    }
  }, [agentPaused, showToast])

  const activeContainer = useMemo(() => {
    const cur = state.containers.find((c) => c.id === state.activeId && !c.sleeping)
    return cur || state.containers.find((c) => !c.sleeping) || null
  }, [state])

  const activeTab: TabItem | null = useMemo(() => {
    if (!activeContainer) return null
    return activeContainer.tabs.find((t) => t.id === activeContainer.activeTabId) || activeContainer.tabs[0] || null
  }, [activeContainer])
  activeTabIdRef.current = activeTab?.id || null

  const splitTab: TabItem | null = useMemo(() => {
    if (!splitTabId || !activeContainer || splitTabId === activeTab?.id) return null
    return activeContainer.tabs.find((t) => t.id === splitTabId) || null
  }, [splitTabId, activeContainer, activeTab])

  const hostIcons = useMemo(() => {
    const map: Record<string, string> = {}
    for (const c of state.containers) {
      for (const t of c.tabs || []) {
        if (!t.favicon || !t.url) continue
        try {
          const h = new URL(t.url).hostname.toLowerCase()
          if (h && !map[h]) map[h] = t.favicon
        } catch {}
      }
    }
    return map
  }, [state.containers])

  const themeMode = (settings.themeMode === 'dark' ? 'dark' : 'light') as 'light' | 'dark'
  const themeAccent = settings.themeAccent || 'edge'

  useEffect(() => {
    applyThemeToDoc(themeMode, themeAccent)
  }, [themeMode, themeAccent])

  const refreshState = useCallback(async () => {
    try {
      const s = await window.fxk.state()
      setState(s)
    } catch {}
  }, [])

  const refreshFavs = useCallback(async (cid?: string | null) => {
    try {
      const f = await window.fxk.fav.list(cid ?? undefined)
      if (f) setFavorites(f)
    } catch {}
  }, [])

  const refreshPower = useCallback(async () => {
    try {
      const st = await window.fxk.powerStats()
      if (st) {
        setFrozenTabs(new Set(st.frozen || []))
        setSleepSavedMB(st.savedMB || 0)
      }
    } catch {}
  }, [])

  const refreshNav = useCallback(async (tabId?: string) => {
    const id = tabId || activeTabIdRef.current
    if (!id) {
      setNavState({ canBack: false, canForward: false, loading: false })
      return
    }
    // 后台页签的事件绝不能覆盖当前活动页签的导航/加载状态
    if (tabId && activeTabIdRef.current && tabId !== activeTabIdRef.current) return
    try {
      const r = await window.fxk.viewNavState(id)
      if (r && (!activeTabIdRef.current || id === activeTabIdRef.current)) {
        setNavState({ canBack: !!r.canBack, canForward: !!r.canForward, loading: !!r.loading })
      }
    } catch {}
  }, [])

  const clearRecycledTab = useCallback((tabId: string) => {
    setRecycledTabs((prev) => {
      if (!prev.has(tabId)) return prev
      const next = new Set(prev)
      next.delete(tabId)
      return next
    })
  }, [])

  const openModal = useCallback(async (kind: ModalKind, opts?: { container?: ContainerItem; fav?: FavItem; settingsTab?: string }) => {
    window.fxk.popover.close('modal')
    window.fxk.sidebarCollapse()
    if (opts?.container) setModalContainer(opts.container)
    if (opts?.fav) setEditingFav(opts.fav)
    setSettingsInitialTab(kind === 'settings' ? (opts?.settingsTab || null) : null)
    if (kind) {
      try {
        const shots = await window.fxk.viewCapture()
        setFreezeShots(shots || [])
      } catch {
        setFreezeShots([])
      }
      window.fxk.viewsHide(true)
    } else {
      setFreezeShots([])
      window.fxk.viewsHide(false)
    }
    setModal(kind)
  }, [])

  const closeModal = useCallback(() => {
    setModal(null)
    setPromptDialog(null)
    setFreezeShots([])
    window.fxk.viewsHide(false)
  }, [])

  const openPrompt = useCallback(async (cfg: PromptDialogState) => {
    window.fxk.popover.close('prompt')
    window.fxk.sidebarCollapse()
    try {
      const shots = await window.fxk.viewCapture()
      setFreezeShots(shots || [])
    } catch {
      setFreezeShots([])
    }
    window.fxk.viewsHide(true)
    setPromptDialog(cfg)
  }, [])

  const closePrompt = useCallback(() => {
    setPromptDialog(null)
    if (!modal) {
      setFreezeShots([])
      window.fxk.viewsHide(false)
    }
  }, [modal])

  useEffect(() => {
    if (window.fxk.platform === 'win32') document.body.classList.add('platform-win')
    // 独立窗口同样保留右侧工具侧栏（--rail-w: 36px），避免拖出容器后丢失侧边栏
    document.documentElement.style.setProperty('--rail-w', '36px')

    const toDlList = (d: unknown): DownloadItem[] => {
      if (Array.isArray(d)) return d as DownloadItem[]
      if (d && typeof d === 'object' && Array.isArray((d as { items?: unknown }).items)) {
        return (d as { items: DownloadItem[] }).items
      }
      return []
    }

    void (async () => {
      try {
        const [st, cfg, dls, gw, act, agentSt] = await Promise.all([
          window.fxk.state(),
          window.fxk.getSettings(),
          window.fxk.downloads(),
          window.fxk.gatewayInfo(),
          window.fxk.agentActivity().catch(() => null),
          window.fxk.agent.status().catch(() => null),
        ])
        // 独立窗口必须先 viewReady() 把主窗口里的 WebContentsView 搬进本窗，
        // 再 setState(st) 触发 ViewportHost 上报 bounds/visible，否则搬入后视图停在隐藏态导致白屏！
        if (window.fxk.detachedId) {
          await window.fxk.viewReady()
        }
        setState(st)
        setSettings(cfg || {})
        const initDls = toDlList(dls)
        setDownloads(initDls)
        dlStateMapRef.current = new Map(initDls.map((x) => [x.id, x.state]))
        dlHydratedRef.current = true
        setGatewayOnline(!!gw?.port)
        if (act) {
          setAgentContainers(new Set(Object.keys(act.containers || {})))
          setAgentTabs(new Set(Object.keys(act.tabs || {})))
          setAgentTabDetails(act.tabs || {})
        }
        if (agentSt) setAgentPaused(!!agentSt.paused)
        const f = await window.fxk.fav.list(st.activeId ?? undefined)
        if (f) setFavorites(f)
      } catch (e) {
        console.error('[ui] bootstrap failed', e)
      }
    })()

    let lastActiveCid = ''
    const unsubs: Array<() => void> = [
      window.fxk.onState((s) => {
        if (lastActiveCid && s?.activeId && s.activeId !== lastActiveCid) {
          setModal((prev) => {
            if (prev === 'settings' || prev === 'credentials' || prev === 'container-auth') {
              setFreezeShots([])
              window.fxk.viewsHide(false)
              return null
            }
            return prev
          })
        }
        if (s?.activeId) lastActiveCid = s.activeId
        setState(s)
      }),
      window.fxk.onSettings((cfg) => setSettings((prev) => ({ ...prev, ...(cfg || {}) }))),
      window.fxk.onGateway((g) => setGatewayOnline(!!g?.port)),
      window.fxk.onDownloads((d) => {
        const list = toDlList(d)
        setDownloads(list)
        const prevMap = dlStateMapRef.current
        const nextMap = new Map(list.map((x) => [x.id, x.state]))
        dlStateMapRef.current = nextMap
        if (!dlHydratedRef.current) return

        const started = list.find((x) => !prevMap.has(x.id) && x.state === 'progressing')
        const completed = list.find((x) => x.state === 'completed' && prevMap.get(x.id) !== 'completed')

        if (completed) {
          setDlPulseKey((k) => k + 1)
          const canAutoOpen =
            !modalRef.current &&
            openPopoverKindRef.current !== 'downloads' &&
            (!window.fxk.detachedId || document.hasFocus())
          if (canAutoOpen) {
            void openPopoverRef.current?.('downloads', dlBtnRef.current, undefined, { force: true, focus: true })
          }
        } else if (started) {
          setDlPulseKey((k) => k + 1)
        }
      }),
      window.fxk.onDownloadDone(() => {}),
      window.fxk.fav.onList((f) => setFavorites(f)),
      window.fxk.onOpenSettings(() => void openModal('settings')),
      window.fxk.onZoomHint((p) => {
        if (!p?.percent) return
        setZoomHint(p.percent)
        if (zoomTimer.current) window.clearTimeout(zoomTimer.current)
        zoomTimer.current = window.setTimeout(() => setZoomHint(null), 1200)
      }),
      window.fxk.onAgentActivity((p) => {
        setAgentContainers(new Set(Object.keys(p?.containers || {})))
        setAgentTabs(new Set(Object.keys(p?.tabs || {})))
        setAgentTabDetails(p?.tabs || {})
      }),
      window.fxk.onViewRecycle((tabId) => {
        createdViews.current.delete(tabId)
        window.fxk.viewDestroy(tabId)
        setRecycledTabs((prev) => {
          if (prev.has(tabId)) return prev
          const next = new Set(prev)
          next.add(tabId)
          return next
        })
      }),
      window.fxk.onEnsureView((job) => {
        const { tabId, containerId, partition, url, zoom } = job || {}
        if (!tabId || createdViews.current.has(tabId)) return
        const cont = stateRef.current.containers.find((c) => c.id === containerId)
          || stateRef.current.containers.find((c) => c.tabs.some((t) => t.id === tabId))
        const tab = cont?.tabs.find((t) => t.id === tabId)
        // 主进程发来的 job 带的是「刚创建那一刻」的真实值，store 可能还没同步到这个页签
        // （state 推送与 ensure-view 是两条独立 IPC，React 渲染更晚）。所以 job 优先、
        // store 兜底：反过来会拿到 undefined 并退化成 about:blank，页签就永远不加载。
        const resolvedCid = containerId || cont?.id
        const resolvedPartition = partition || cont?.partition
        if (!resolvedCid || !resolvedPartition) return
        createdViews.current.add(tabId)
        setRecycledTabs((prev) => {
          if (!prev.has(tabId)) return prev
          const next = new Set(prev)
          next.delete(tabId)
          return next
        })
        void window.fxk.viewCreate({
          tabId,
          containerId: resolvedCid,
          partition: resolvedPartition,
          url: url || tab?.url || 'about:blank',
          zoom: zoom ?? tab?.zoom ?? null,
          borderRadius: 9,
        })
      }),
      window.fxk.cred.onPrompt((p) => {
        setCredPrompt(p)
        if (!p?.token) return
        const cardW = 340
        const cardH = 152
        const bounds = {
          x: Math.max(12, Math.round(window.innerWidth - cardW - 14)),
          y: 74,
          width: cardW,
          height: cardH,
        }
        void openPopoverRef.current?.(
          'cred-prompt',
          null,
          {
            token: p.token,
            host: p.host || '',
            username: p.username || '',
            isUpdate: !!p.isUpdate,
          },
          { focus: false, force: true, mode: 'rect', bounds },
        )
      }),
      window.fxk.cred.onAuto((p) => {
        if (p?.message) showToast(p.message, 2800)
      }),
      window.fxk.popover.onClosed(() => setOpenPopoverKind(null)),
      window.fxk.onViewEvent((ev) => {
        const { tabId, type, payload } = ev || {}
        if (!tabId) return
        if (type === 'did-start-loading') {
          setLoadingTabs((prev) => new Set(prev).add(tabId))
          if (tabId === activeTabIdRef.current) void refreshNav(tabId)
        } else if (type === 'did-stop-loading' || type === 'did-finish-load' || type === 'did-fail-load') {
          setLoadingTabs((prev) => {
            if (!prev.has(tabId)) return prev
            const next = new Set(prev)
            next.delete(tabId)
            return next
          })
          setPendingNav((prev) => (prev && prev.tabId === tabId ? null : prev))
          if (tabId === activeTabIdRef.current) void refreshNav(tabId)
          if (type === 'did-finish-load') {
            const tab = stateRef.current.containers.flatMap((c) => c.tabs || []).find((x) => x.id === tabId)
            if (tab && /^https?:\/\/([^/]+\.)?fxiaoke\.com\b/i.test(tab.url || '') && isGenericFxTitle(tab.title)) {
              window.setTimeout(() => {
                void window.fxk.viewEval(tabId, `(() => {
                  const sels = [
                    '.fx-breadcrumb-item:last-child',
                    '.ant-breadcrumb > span:last-child',
                    '[class*="crumb"] [class*="active"]',
                    '[class*="nav"][class*="active"]',
                    '[class*="menu-item"][class*="selected"]',
                    '[class*="menu-item"][class*="active"]',
                    'h1', 'h2'
                  ];
                  for (const s of sels) {
                    const el = document.querySelector(s);
                    const tx = (el && el.textContent || '').replace(/\\s+/g, ' ').trim();
                    if (tx && tx.length >= 2 && tx.length <= 24 && !/^(?:纷享销客|纷享|首页|消息|通知)$/.test(tx)) return tx;
                  }
                  return '';
                })()`).then((guessed) => {
                  if (typeof guessed === 'string' && guessed.trim()) {
                    void window.fxk.setTabMeta(tabId, { title: guessed.trim() })
                  }
                }).catch(() => {})
              }, 900)
            }
          }
        } else if (type === 'page-title-updated' && typeof payload?.title === 'string') {
          void window.fxk.setTabMeta(tabId, { title: payload.title })
        } else if (type === 'page-favicon-updated' && Array.isArray(payload?.favicons)) {
          const icon = payload.favicons.find((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 20000)
          if (icon) void window.fxk.setTabMeta(tabId, { favicon: icon })
        } else if (type === 'did-navigate' || type === 'did-navigate-in-page') {
          if (typeof payload?.url === 'string') {
            void window.fxk.setTabMeta(tabId, { url: payload.url })
          }
          setPendingNav((prev) => (prev && prev.tabId === tabId ? null : prev))
          if (tabId === activeTabIdRef.current) void refreshNav(tabId)
        } else if (type === 'ipc-message') {
          const ch = String(payload?.channel || '')
          if (ch === 'fxk-zoom-wheel') {
            const args = Array.isArray(payload?.args) ? payload.args : []
            void window.fxk.zoom(args[0] === 'out' ? 'out' : 'in', tabId, 'wheel')
          } else if (ch === 'fxk-open-cred-manager') {
            void openModal('credentials')
          } else if (ch === 'fxk-passkey-fail' || ch === 'fxk-passkey-unsupported' || ch === 'fxk-passkey-hang') {
            const tab = stateRef.current.containers.flatMap((c) => c.tabs || []).find((x) => x.id === tabId)
            setPasskeyBanner({
              kind: ch === 'fxk-passkey-hang' ? 'passkey-hang' : 'passkey',
              tabId,
              url: tab?.url || '',
            })
          }
        }
      }),
    ]

    const powerTimer = window.setInterval(refreshPower, 8000)
    void refreshPower()

    return () => {
      for (const fn of unsubs) { try { fn() } catch {} }
      window.clearInterval(powerTimer)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (activeContainer?.id) void refreshFavs(activeContainer.id)
  }, [activeContainer?.id, refreshFavs])

  useEffect(() => {
    setPendingNav((prev) => (prev && prev.tabId !== activeTab?.id ? null : prev))
    void refreshNav(activeTab?.id)
  }, [activeTab?.id, refreshNav])

  useEffect(() => {
    const tid = activeTab?.id || ''
    const url = activeTab?.url || ''
    if (tid && GOOGLE_BLOCK_URL.test(url)) {
      if (url !== dismissedGoogleUrl.current) {
        setPasskeyBanner((prev) => (prev?.kind === 'google' && prev.tabId === tid && prev.url === url ? prev : { kind: 'google', tabId: tid, url }))
      }
      return
    }
    setPasskeyBanner((prev) => {
      if (!prev) return null
      if (prev.kind === 'google') return null
      if (prev.tabId !== tid) return null
      return prev
    })
  }, [activeTab?.id, activeTab?.url])

  const dismissPasskeyBanner = useCallback(() => {
    setPasskeyBanner((prev) => {
      if (prev?.kind === 'google' && prev.url) dismissedGoogleUrl.current = prev.url
      return null
    })
  }, [])

  const updateSettings = useCallback(async (patch: Partial<BrowserSettings>) => {
    const next = await window.fxk.setSettings(patch)
    setSettings(next)
    return next
  }, [])

  const navigateInput = useCallback(async (raw: string) => {
    if (!activeContainer) return
    const text = raw.trim()
    if (!text) return
    const tabId = activeTab?.id || null
    const isDirectUrl = looksLikeUrl(text)
    const initialDisplay = isDirectUrl ? normalizeInputUrl(text) : text

    // 回车瞬间立即更新待导航状态与加载态：避免地址栏失焦回弹成空白/旧网址，也杜绝无反馈假死感
    if (tabId) {
      setPendingNav({ tabId, url: isDirectUrl ? initialDisplay : '', displayText: initialDisplay, startedAt: Date.now() })
      setLoadingTabs((prev) => {
        if (prev.has(tabId)) return prev
        const next = new Set(prev)
        next.add(tabId)
        return next
      })
    }

    let targetUrl = ''
    try {
      if (isDirectUrl) {
        targetUrl = normalizeInputUrl(text)
      } else {
        const res = await window.fxk.searchUrl(text, activeContainer.id, tabId || undefined)
        targetUrl = res?.url || `https://www.bing.com/search?q=${encodeURIComponent(text)}`
      }
    } catch {
      targetUrl = isDirectUrl ? normalizeInputUrl(text) : `https://www.bing.com/search?q=${encodeURIComponent(text)}`
    }

    if (!activeTab || !tabId) {
      await window.fxk.newTab(activeContainer.id, targetUrl)
      return
    }

    setPendingNav((prev) => (prev && prev.tabId === tabId ? { ...prev, url: targetUrl } : prev))

    // 统一走主进程 fxk:tab:goto：自动处理 F1 跨容器路由、休眠/冻结解冻、已回收视图重建、同址刷新
    try {
      const res = await window.fxk.goto(activeContainer.id, tabId, targetUrl)
      const ok = typeof res === 'boolean' ? res : !!res?.ok
      const routed = typeof res === 'object' && !!res?.routed
      const created = typeof res === 'object' && !!res?.created
      if (routed) {
        setPendingNav((prev) => (prev && prev.tabId === tabId ? null : prev))
        setLoadingTabs((prev) => {
          if (!prev.has(tabId)) return prev
          const next = new Set(prev)
          next.delete(tabId)
          return next
        })
        return
      }
      if (created) {
        createdViews.current.add(tabId)
        clearRecycledTab(tabId)
        setViewSyncTick((n) => n + 1)
      }
      if (!ok) {
        setPendingNav((prev) => (prev && prev.tabId === tabId ? null : prev))
        setLoadingTabs((prev) => {
          if (!prev.has(tabId)) return prev
          const next = new Set(prev)
          next.delete(tabId)
          return next
        })
        showToast('跳转失败，请重试')
      }
    } catch {
      setPendingNav((prev) => (prev && prev.tabId === tabId ? null : prev))
      setLoadingTabs((prev) => {
        if (!prev.has(tabId)) return prev
        const next = new Set(prev)
        next.delete(tabId)
        return next
      })
      showToast('跳转失败，请重试')
    }
  }, [activeContainer, activeTab, clearRecycledTab, showToast])

  const openUrlInNewTab = useCallback(async (url: string) => {
    if (!activeContainer) return
    await window.fxk.newTab(activeContainer.id, url, activeTab?.id ? { afterTabId: activeTab.id } : undefined)
  }, [activeContainer, activeTab?.id])

  const closeTabWithUndo = useCallback(async (containerId: string, tabId: string) => {
    const c = state.containers.find((x) => x.id === containerId)
    const t = c?.tabs.find((x) => x.id === tabId)
    if (t?.url) closedStack.current.push({ containerId, url: t.url })
    if (splitTabId === tabId) setSplitTabId(null)
    createdViews.current.delete(tabId)
    setRecycledTabs((prev) => {
      if (!prev.has(tabId)) return prev
      const next = new Set(prev)
      next.delete(tabId)
      return next
    })
    window.fxk.viewDestroy(tabId)
    await window.fxk.closeTab(containerId, tabId)
  }, [state.containers, splitTabId])

  const reopenClosedTab = useCallback(async () => {
    const item = closedStack.current.pop()
    if (!item) { showToast('没有最近关闭的标签页'); return }
    await window.fxk.newTab(item.containerId, item.url)
  }, [showToast])

  const openPopover = useCallback(async (
    kind: PopoverPayload['kind'],
    anchorEl?: HTMLElement | null,
    data?: Record<string, unknown>,
    opts?: { focus?: boolean; force?: boolean; mode?: 'full' | 'rect'; bounds?: { x: number; y: number; width: number; height: number } },
  ) => {
    window.fxk.sidebarCollapse()
    if (!opts?.force && openPopoverKind === kind && kind !== 'omni') {
      window.fxk.popover.close('toggle')
      setOpenPopoverKind(null)
      return
    }
    const resolvedAnchor = anchorEl || (kind === 'downloads' ? dlBtnRef.current : null)
    const r = resolvedAnchor?.getBoundingClientRect()
    const anchorRect = r ? { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } : undefined
    setOpenPopoverKind(kind)
    await window.fxk.popover.open({
      token: `${kind}-${Date.now()}`,
      kind,
      anchorRect,
      theme: { mode: themeMode, accent: themeAccent },
      focus: opts?.focus,
      mode: opts?.mode || 'full',
      bounds: opts?.bounds,
      data: {
        ...(data || {}),
        containerId: activeContainer?.id || null,
        activeTabId: activeTab?.id || null,
        activeWcId: activeTab?.wcId || null,
        zoomPercent: Math.round((activeTab?.zoom || 1) * 100),
        showFavBar: settings.showFavBar !== false,
        splitActive: !!splitTab,
        hostIcons: kind === 'favorites' ? hostIcons : undefined,
      },
    })
  }, [openPopoverKind, themeMode, themeAccent, activeContainer?.id, activeTab?.id, activeTab?.wcId, activeTab?.zoom, settings.showFavBar, splitTab, hostIcons])
  openPopoverRef.current = openPopover

  const toggleSplit = useCallback(() => {
    if (splitTabId) {
      setSplitTabId(null)
    } else if (activeContainer && activeContainer.tabs.length >= 2) {
      const other = activeContainer.tabs.find((t) => t.id !== activeTab?.id)
      if (other) setSplitTabId(other.id)
    } else {
      showToast('当前容器至少需要 2 个标签页')
    }
  }, [splitTabId, activeContainer, activeTab?.id, showToast])

  // 监听来自独立浮层的语义动作（包含自绘 Edge 更多菜单全部操作）
  useEffect(() => {
    return window.fxk.popover.onAction((msg) => {
      const { type, payload } = msg || {}
      if (type === 'navigate' && typeof payload?.url === 'string') {
        omniRef.current?.blur()
        void navigateInput(payload.url)
        window.fxk.popover.close('navigate')
      } else if (type === 'open-tab' && typeof payload?.url === 'string') {
        void openUrlInNewTab(payload.url)
        window.fxk.popover.close('open-tab')
      } else if (type === 'open-group-tab') {
        const cid = (typeof payload?.containerId === 'string' && payload.containerId) || activeContainer?.id
        const gid = typeof payload?.groupId === 'string' ? payload.groupId : undefined
        const u = typeof payload?.url === 'string' ? payload.url : ''
        if (cid) void window.fxk.newTab(cid, u, gid ? { groupId: gid } : undefined)
        window.fxk.popover.close('open-group-tab')
      } else if (type === 'open-settings-tab') {
        const targetTab = typeof payload?.tab === 'string' ? payload.tab : undefined
        window.fxk.popover.close('open-settings-tab')
        void openModal('settings', { settingsTab: targetTab })
      } else if (type === 'cred-resolve') {
        const token = typeof payload?.token === 'string' ? payload.token : ''
        const act = payload?.action === 'save' || payload?.action === 'never' ? payload.action : 'dismiss'
        if (token) void window.fxk.cred.resolve(token, act)
        setCredPrompt(null)
        window.fxk.popover.close('cred-resolve')
        if (act === 'save') showToast('已保存账号密码')
        else if (act === 'never') showToast('此站点不再提示保存')
      } else if (type === 'set-theme') {
        const patch: Partial<BrowserSettings> = {}
        if (payload?.mode === 'light' || payload?.mode === 'dark') patch.themeMode = payload.mode
        if (typeof payload?.accent === 'string') patch.themeAccent = payload.accent
        void updateSettings(patch)
      } else if (type === 'set-search-engine' && typeof payload?.engineId === 'string') {
        void updateSettings({ searchEngine: payload.engineId })
        window.fxk.popover.close('set-search-engine')
        if (typeof payload?.label === 'string' && payload.label) {
          showToast(`已切换搜索引擎：${payload.label}`, 1600)
        }
      } else if (type === 'save-custom-engines' && Array.isArray(payload?.customSearchEngines)) {
        const patch: Partial<BrowserSettings> = {
          customSearchEngines: payload.customSearchEngines as BrowserSettings['customSearchEngines'],
        }
        if (typeof payload?.searchEngine === 'string' && payload.searchEngine) {
          patch.searchEngine = payload.searchEngine
        }
        void updateSettings(patch)
        if (payload?.close) window.fxk.popover.close('save-custom-engines')
        if (typeof payload?.toast === 'string' && payload.toast) showToast(payload.toast, 1800)
      } else if (type === 'toast' && typeof payload?.text === 'string') {
        showToast(payload.text)
      } else if (type === 'edit-fav' && payload?.fav) {
        void openModal('fav-edit', { fav: payload.fav as FavItem })
      } else if (type === 'find-close') {
        void window.fxk.setFindOpen(false)
        window.fxk.popover.close('find-close')
      } else if (type === 'create-container') {
        const region = typeof payload?.region === 'string' ? payload.region : ''
        const ephemeral = !!payload?.ephemeral
        const profile = getRegionProfile(region)
        window.fxk.popover.close('create-container')
        void window.fxk.createContainer({
          name: ephemeral
            ? (profile ? `${profile.badge} 临时` : '临时容器')
            : (profile ? profile.defaultName : undefined),
          ephemeral: ephemeral || undefined,
          region: profile?.id || undefined,
        }).then(async () => {
          if (ephemeral) {
            showToast(profile ? `已新建 ${profile.flag} ${profile.badge} 临时隔离容器` : '已新建临时隔离容器（关闭即销毁）')
          } else {
            showToast(profile ? `已新建 ${profile.flag} ${profile.label}容器` : '已新建标准容器')
          }
          await refreshState()
        }).catch(() => {
          showToast(ephemeral ? '新建临时容器失败' : '新建容器失败')
        })
      } else if (type === 'menu-cmd') {
        const cmd = String(payload?.cmd || '')
        window.fxk.popover.close('menu-cmd')
        if (cmd === 'new-tab' && activeContainer) void window.fxk.newTab(activeContainer.id, '')
        else if (cmd === 'new-container') void openModal('new-container')
        else if (cmd === 'favorites') void openPopover('favorites')
        else if (cmd === 'toggle-favbar') void updateSettings({ showFavBar: settings.showFavBar === false })
        else if (cmd === 'history') void openModal('history')
        else if (cmd === 'downloads') void openPopover('downloads')
        else if (cmd === 'find') { void window.fxk.setFindOpen(true); void openPopover('find') }
        else if (cmd === 'split') toggleSplit()
        else if (cmd === 'reload-all' && activeContainer) {
          void window.fxk.reloadAll(activeContainer.id).then((n) => showToast(`已刷新 ${n} 个标签页`))
        } else if (cmd === 'sleep-all') {
          void window.fxk.sleepAll().then((r) => { showToast(`已休眠 ${r.frozen} 个后台标签页`); void refreshPower() })
        } else if (cmd === 'credentials') void openModal('credentials')
        else if (cmd === 'devtools' && activeContainer && activeTab) void window.fxk.devtools(activeContainer.id, activeTab.id)
        else if (cmd === 'settings') void openModal('settings')
      }
    })
  }, [navigateInput, openUrlInNewTab, updateSettings, showToast, openModal, openPopover, activeContainer, activeTab, settings.showFavBar, toggleSplit, refreshPower, refreshState])

  // 100% 对接 app-keys.js 全部 21 个快捷键
  useEffect(() => {
    const offClose = window.fxk.onCloseTabShortcut(({ containerId, tabId }) => {
      void closeTabWithUndo(containerId, tabId)
    })
    const offApp = window.fxk.onAppShortcut(({ name }) => {
      if (name === 'new-tab' && activeContainer) void window.fxk.newTab(activeContainer.id, '')
      else if (name === 'reopen-tab') void reopenClosedTab()
      else if (name === 'new-container') void openModal('new-container')
      else if (name === 'open-settings') void openModal('settings')
      else if (name === 'toggle-sidebar') setSidebarVisible((v) => !v)
      else if (name === 'toggle-rail') { setSidebarVisible(true); setSidebarRail((v) => !v) }
      else if (name === 'palette') void openModal('palette')
      else if (name === 'history-panel') void openModal('history')
      else if (name === 'downloads-panel') void openPopover('downloads')
      else if (name === 'favorites-panel') void openPopover('favorites')
      else if (name === 'find-bar' || name === 'find-bar-force' || name === 'find') {
        void window.fxk.setFindOpen(true)
        void openPopover('find')
      } else if (name === 'close-find') {
        void window.fxk.setFindOpen(false)
        if (openPopoverKind === 'find') window.fxk.popover.close('escape')
      } else if (name === 'focus-omni' || name === 'omni-suggest') {
        void window.fxk.focusShell()
        setTimeout(() => { omniRef.current?.focus(); omniRef.current?.select() }, 20)
      } else if (name === 'home-tab' && activeContainer && activeTab) {
        void window.fxk.newTab(activeContainer.id, '')
      } else if (name === 'reload-page' && activeContainer && activeTab) {
        void window.fxk.reload(activeContainer.id, activeTab.id)
      } else if (name === 'reload-hard' && activeContainer && activeTab) {
        void window.fxk.reload(activeContainer.id, activeTab.id, { ignoreCache: true })
      } else if (name === 'nav-back' && activeContainer && activeTab) {
        void window.fxk.back(activeContainer.id, activeTab.id)
      } else if (name === 'nav-forward' && activeContainer && activeTab) {
        void window.fxk.forward(activeContainer.id, activeTab.id)
      } else if (name === 'prev-container' || name === 'next-container') {
        const list = state.containers.filter((c) => !c.sleeping)
        if (list.length >= 2 && activeContainer) {
          const idx = list.findIndex((c) => c.id === activeContainer.id)
          const step = name === 'next-container' ? 1 : -1
          const next = list[(idx + step + list.length) % list.length]
          if (next) void window.fxk.activateContainer(next.id)
        }
      } else if (/^tab-[1-9]$/.test(name) && activeContainer) {
        const idx = Number(name.slice(4)) - 1
        const target = idx === 8 ? activeContainer.tabs[activeContainer.tabs.length - 1] : activeContainer.tabs[idx]
        if (target) void window.fxk.activateTab(activeContainer.id, target.id)
      } else if (name === 'toggle-split') {
        toggleSplit()
      } else if (name === 'sleep-all') {
        void window.fxk.sleepAll().then((r) => {
          showToast(`已休眠 ${r.frozen} 个后台标签页`)
          void refreshPower()
        })
      } else if (name === 'bookmark-current' && activeTab && activeContainer) {
        void window.fxk.fav.add({
          title: activeTab.title || activeTab.url,
          url: activeTab.url,
          favicon: activeTab.favicon,
          containerId: activeContainer.id,
        }).then(() => {
          showToast('已加入收藏夹')
          void refreshFavs(activeContainer.id)
        })
      }
    })
    return () => { offClose(); offApp() }
  }, [state.containers, activeContainer, activeTab, closeTabWithUndo, reopenClosedTab, openModal, openPopover, openPopoverKind, toggleSplit, showToast, refreshPower, refreshFavs])

  return {
    state,
    settings,
    favorites,
    downloads,
    gatewayOnline,
    loadingTabs,
    frozenTabs,
    recycledTabs,
    sleepSavedMB,
    navState,
    pendingNav,
    viewSyncTick,
    clearRecycledTab,
    agentContainers,
    agentTabs,
    agentTabDetails,
    agentPaused,
    toggleAgentPaused,
    activeContainer,
    activeTab,
    splitTab,
    splitTabId,
    setSplitTabId,
    toggleSplit,
    splitRatio,
    setSplitRatio,
    sidebarVisible,
    setSidebarVisible,
    sidebarRail,
    setSidebarRail,
    sidebarWidth,
    setSidebarWidth,
    modal,
    settingsInitialTab,
    modalContainer,
    editingFav,
    openModal,
    closeModal,
    promptDialog,
    openPrompt,
    closePrompt,
    toastMsg,
    showToast,
    zoomHint,
    passkeyBanner,
    setPasskeyBanner,
    dismissPasskeyBanner,
    hostIcons,
    credPrompt,
    setCredPrompt,
    freezeShots,
    openPopoverKind,
    openPopover,
    createdViews,
    omniRef,
    dlBtnRef,
    dlPulseKey,
    themeMode,
    themeAccent,
    refreshState,
    refreshFavs,
    refreshPower,
    refreshNav,
    updateSettings,
    navigateInput,
    openUrlInNewTab,
    closeTabWithUndo,
    reopenClosedTab,
  }
}
