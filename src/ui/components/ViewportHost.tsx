import React, { useEffect, useRef } from 'react'
import { KeyRound, Plus, ShieldAlert, X } from 'lucide-react'
import type { AgentTabActivity, ContainerItem, TabItem } from '../types/fxk'
import type { PasskeyBannerState } from '../store/useBrowserStore'

interface ViewportHostProps {
  containers: ContainerItem[]
  activeContainer: ContainerItem | null
  activeTab: TabItem | null
  splitTab: TabItem | null
  splitRatio: number
  onSplitRatioChange: (r: number) => void
  createdViews: React.MutableRefObject<Set<string>>
  freezeShots: Array<{ tabId: string; rect: { x: number; y: number; width: number; height: number }; dataUrl: string }>
  passkeyBanner: PasskeyBannerState | null
  onDismissPasskey: () => void
  onToast: (msg: string) => void
  onNewContainer: () => void
  onViewCreated?: (tabId: string) => void
  viewSyncTick?: number
  showFavBar?: boolean
  agentTabDetails?: Record<string, AgentTabActivity>
  agentPaused?: boolean
  onToggleAgentPause?: () => void
  onOpenAgentDrawer?: () => void
}

const CANVAS_RADIUS = 9
const BOTTOM_GAP = 4

function resolveExternalUrl (rawUrl: string, isGoogle: boolean): string {
  if (!isGoogle) return rawUrl
  try {
    let cur = new URL(rawUrl)
    for (let i = 0; i < 3; i++) {
      const next = cur.searchParams.get('continue') || cur.searchParams.get('followup')
      if (!next || !/^https?:\/\//i.test(next)) break
      const parsed = new URL(next)
      if (parsed.hostname === cur.hostname && parsed.pathname === cur.pathname) break
      cur = parsed
      if (!/accounts\.google\.com/i.test(cur.hostname) && !/\/signin\b/i.test(cur.pathname)) break
    }
    if (/accounts\.google\.com/i.test(cur.hostname) && /rejected/i.test(cur.pathname)) {
      return 'https://accounts.google.com/'
    }
    return cur.toString()
  } catch {
    return 'https://accounts.google.com/'
  }
}

export const ViewportHost: React.FC<ViewportHostProps> = ({
  containers,
  activeContainer,
  activeTab,
  splitTab,
  splitRatio,
  onSplitRatioChange,
  createdViews,
  freezeShots,
  passkeyBanner,
  onDismissPasskey,
  onToast,
  onNewContainer,
  onViewCreated,
  viewSyncTick,
  showFavBar,
  agentTabDetails,
  agentPaused,
  onToggleAgentPause,
  onOpenAgentDrawer,
}) => {
  const frameRef = useRef<HTMLDivElement | null>(null)
  const leftPaneRef = useRef<HTMLDivElement | null>(null)
  const rightPaneRef = useRef<HTMLDivElement | null>(null)
  const railSlotRef = useRef<HTMLDivElement | null>(null)
  // 上一次真正上报给主进程的几何（x/y/w/h/radius）。用途有二：
  // ① 抑制重复 IPC（巡检每 200ms 都会读一次矩形，几何没变就不该打扰主进程）；
  // ② 让「只位移不缩放」的布局变化也能被发现（见 syncGeometry 注释）。
  const lastGeomRef = useRef<Map<string, string>>(new Map())

  // 用 ref 读取最新容器/页签元信息，避免 title/favicon 变更导致 effect 反复重跑、狂刷 viewVisible/repaint
  const latestRef = useRef({ activeContainer, activeTab, splitTab, onViewCreated })
  latestRef.current = { activeContainer, activeTab, splitTab, onViewCreated }
  const activeContainerId = activeContainer?.id || null
  const activeTabId = activeTab?.id || null
  const splitTabId = splitTab?.id || null

  const activeAgent = activeTab ? agentTabDetails?.[activeTab.id] : undefined
  const splitAgent = splitTab ? agentTabDetails?.[splitTab.id] : undefined
  const takeover = activeAgent || splitAgent || null
  const agentControlledActive = !!activeAgent
  const agentControlledSplit = !!splitAgent
  const takeoverOp = takeover
    ? [takeover.op || 'operate', takeover.detail || ''].filter(Boolean).join(' · ')
    : ''

  useEffect(() => {
    let cancelled = false
    // 容器 / 页签 / 接管态变化时强制重新对齐一次：清空缓存后下一次 syncGeometry 必然上报。
    lastGeomRef.current.clear()
    const curContainer = latestRef.current.activeContainer
    const curActiveTab = latestRef.current.activeTab
    const curSplitTab = latestRef.current.splitTab
    const visibleIds = new Set<string>()
    if (activeTabId) visibleIds.add(activeTabId)
    if (splitTabId) visibleIds.add(splitTabId)

    const ensureView = async (tab: TabItem) => {
      if (!curContainer) return
      if (!createdViews.current.has(tab.id)) {
        createdViews.current.add(tab.id)
        try {
          const res = await window.fxk.viewCreate({
            tabId: tab.id,
            containerId: curContainer.id,
            partition: curContainer.partition,
            url: tab.url || 'about:blank',
            zoom: tab.zoom || null,
            borderRadius: CANVAS_RADIUS,
          })
          if (!res) {
            createdViews.current.delete(tab.id)
          } else {
            latestRef.current.onViewCreated?.(tab.id)
          }
        } catch {
          createdViews.current.delete(tab.id)
        }
      }
    }

    const syncGeometry = () => {
      const syncPane = (tid: string | null, pane: HTMLDivElement | null) => {
        if (!tid) return
        if (!pane) { lastGeomRef.current.delete(tid); return }
        const r = pane.getBoundingClientRect()
        // agent-controlled 的 3px padding 是壳层流光边框：原生视图必须内缩同样的距离，
        // 否则 WebContentsView 会直接盖住彩色边框，光效等于没画。
        const inset = pane.classList.contains('agent-controlled') ? 3 : 0
        const width = Math.round(r.width - inset * 2)
        const height = Math.round(r.height - inset * 2)
        if (!(width > 10 && height > 10)) return
        const next = {
          x: Math.round(r.left + inset),
          y: Math.round(r.top + inset),
          width,
          height,
          radius: Math.max(0, CANVAS_RADIUS - inset),
        }
        // 只上报真正变了的几何。ResizeObserver 只在「尺寸」变化时回调，
        // 接管状态条 / 收藏栏 / 提示条这类「插一行把画布整体下移、尺寸不变」的布局变化它不会触发，
        // 原生视图就会停在旧位置（表现为页面顶部被裁、底部留白）。
        const key = `${next.x},${next.y},${next.width},${next.height},${next.radius}`
        if (lastGeomRef.current.get(tid) === key) return
        lastGeomRef.current.set(tid, key)
        window.fxk.viewBounds(tid, next)
      }
      syncPane(activeTabId, leftPaneRef.current)
      if (splitTabId) syncPane(splitTabId, rightPaneRef.current)
    }

    void (async () => {
      if (curActiveTab) await ensureView(curActiveTab)
      if (cancelled) return
      if (curSplitTab) await ensureView(curSplitTab)
      if (cancelled) return

      for (const tabId of createdViews.current) {
        if (!visibleIds.has(tabId)) {
          window.fxk.viewVisible(tabId, false)
        }
      }

      syncGeometry()
      if (activeTabId) window.fxk.viewVisible(activeTabId, true)
      if (splitTabId) window.fxk.viewVisible(splitTabId, true)
    })()

    const ro = new ResizeObserver(() => syncGeometry())
    if (frameRef.current) ro.observe(frameRef.current)
    if (leftPaneRef.current) ro.observe(leftPaneRef.current)
    if (rightPaneRef.current) ro.observe(rightPaneRef.current)
    window.addEventListener('resize', syncGeometry)

    // 几何巡检兜底：ResizeObserver 只认尺寸变化，接管状态条这类「整体下移但高度由 flex 吸收」
    // 或收藏栏显隐叠加的布局变化会漏回调。200ms 比对一次、只上报变化的矩形，成本可忽略，
    // 但能保证任何漏网的位移在 200ms 内自动收敛，不会留下「页面顶部被裁」的错位。
    const geomTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') syncGeometry()
    }, 200)

    return () => {
      cancelled = true
      window.clearInterval(geomTimer)
      ro.disconnect()
      window.removeEventListener('resize', syncGeometry)
    }
  }, [activeContainerId, activeTabId, splitTabId, splitRatio, viewSyncTick, createdViews, agentControlledActive, agentControlledSplit, agentPaused])

  useEffect(() => {
    const slot = railSlotRef.current
    const frame = frameRef.current
    if (!slot || !frame) return
    const reportRail = () => {
      const sr = slot.getBoundingClientRect()
      const fr = frame.getBoundingClientRect()
      if (sr.width > 0 && fr.height > 0) {
        window.fxk.sidebarBounds({
          x: Math.round(sr.left),
          y: Math.round(fr.top),
          width: Math.round(sr.width),
          height: Math.round(fr.height + BOTTOM_GAP),
        })
      }
    }
    reportRail()
    const raf = requestAnimationFrame(reportRail)
    const ro = new ResizeObserver(reportRail)
    ro.observe(slot)
    ro.observe(frame)
    window.addEventListener('resize', reportRail)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('resize', reportRail)
    }
  }, [showFavBar, passkeyBanner])

  const startSplitDrag = (e: React.MouseEvent) => {
    e.preventDefault()
    const frame = frameRef.current
    if (!frame) return
    const rect = frame.getBoundingClientRect()
    const onMove = (ev: MouseEvent) => {
      const ratio = (ev.clientX - rect.left) / Math.max(1, rect.width)
      onSplitRatioChange(Math.max(0.25, Math.min(0.75, ratio)))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const handleOpenExternal = async () => {
    const rawUrl = passkeyBanner?.url || activeTab?.url || ''
    if (!/^https?:\/\//i.test(rawUrl)) { onToast('当前页无法在外部打开'); return }
    const isGoogle = passkeyBanner?.kind === 'google'
    const url = resolveExternalUrl(rawUrl, isGoogle)
    const r = await (isGoogle ? window.fxk.openExternal(url) : window.fxk.openInSafari(url))
    if (!r || r.ok) {
      onDismissPasskey()
      onToast(isGoogle ? '已在系统浏览器打开' : '已在 Safari 打开')
    } else {
      onToast('打开失败')
    }
  }

  return (
    <>
      {takeover && (
        <div className={`agent-takeover-bar${agentPaused ? ' is-paused' : ''}`} role="status" aria-live="polite">
          <span className="agent-takeover-dot" aria-hidden="true" />
          <span className="agent-takeover-label">{agentPaused ? 'Agent 已暂停' : 'Agent 接管中'}</span>
          <span className="agent-takeover-op" title={takeoverOp}>
            {takeover.actor && takeover.actor !== 'agent' && !/^conn-\d+$/.test(takeover.actor) ? `${takeover.actor} · ` : ''}{takeoverOp}
          </span>
          <span className="agent-takeover-spacer" />
          <button
            type="button"
            className="agent-takeover-btn"
            onClick={onToggleAgentPause}
            title={agentPaused ? '恢复 Agent 操作' : '暂停 Agent 写操作 (F6)'}
          >
            {agentPaused ? '恢复' : '暂停 (F6)'}
          </button>
          <button
            type="button"
            className="agent-takeover-btn subtle"
            onClick={onOpenAgentDrawer}
            title="查看 Agent 近期操作"
          >
            活动详情
          </button>
        </div>
      )}

      <div className="canvas-frame" id="viewport" ref={frameRef}>
        <div
          className={`canvas-pane${agentControlledActive ? ' agent-controlled' : ''}${agentControlledActive && agentPaused ? ' agent-paused' : ''}`}
          ref={leftPaneRef}
          style={splitTab ? { flex: `0 0 ${(splitRatio * 100).toFixed(2)}%` } : undefined}
        >
          {freezeShots.map((s) => (
            <img key={s.tabId} className="freeze-img" src={s.dataUrl} alt="" style={{ objectFit: 'fill' }} />
          ))}
        </div>

        {splitTab && (
          <>
            <div
              className="split-divider"
              onMouseDown={startSplitDrag}
              onDoubleClick={() => onSplitRatioChange(0.5)}
            />
            <div
              className={`canvas-pane${agentControlledSplit ? ' agent-controlled' : ''}${agentControlledSplit && agentPaused ? ' agent-paused' : ''}`}
              ref={rightPaneRef}
            />
          </>
        )}

        {containers.length === 0 && (
          <div className="empty-stage">
            <h2>Strata</h2>
            <p>每个容器独立隔离登录态</p>
            <button className="btn primary" onClick={onNewContainer}>
              <Plus size={15} />
              <span>新建容器</span>
            </button>
          </div>
        )}
      </div>

      {passkeyBanner && (
        <div className="banner-tip">
          {passkeyBanner.kind === 'google'
            ? <ShieldAlert size={15} strokeWidth={1.7} style={{ color: 'var(--amber)', flex: 'none' }} />
            : <KeyRound size={15} strokeWidth={1.7} style={{ color: 'var(--accent)', flex: 'none' }} />}
          <span style={{ flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {passkeyBanner.kind === 'google'
              ? 'Google 拒绝内置浏览器登录'
              : passkeyBanner.kind === 'passkey-hang'
                ? '通行证登录无响应，请用 Safari 或密码登录'
                : '当前页需要通行证，请用 Safari 或密码登录'}
          </span>
          <button className="btn primary sm" onClick={() => void handleOpenExternal()}>
            {passkeyBanner.kind === 'google' ? '系统浏览器打开' : 'Safari 打开'}
          </button>
          {passkeyBanner.kind !== 'google' && (
            <button
              className="btn sm"
              onClick={() => {
                onDismissPasskey()
                onToast('请在页面选择密码登录')
              }}
            >
              改用密码
            </button>
          )}
          <button className="ico-btn sm" onClick={onDismissPasskey}>
            <X size={14} />
          </button>
        </div>
      )}

      <div className="right-rail-slot" ref={railSlotRef} />
    </>
  )
}
