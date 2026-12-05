import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Plus,
  Search,
  Palette,
  PanelLeft,
  EyeOff,
  ExternalLink,
  Merge,
} from 'lucide-react'
import type { ContainerItem, DetachedRef, NativeMenuItem } from '../types/fxk'
import { CONTAINER_COLORS, containerColorOf } from '../constants/themes'
import { REGION_PROFILES, formatRegionSummary, getRegionProfile } from '../../shared/region-profiles.js'
import {
  DRAG_THRESHOLD_PX,
  captureFlipRects,
  layoutBoxInContainer,
  playFlipAnimations,
  setBodyDragging,
  suppressNextClick,
  type SettleSpec,
} from '../utils/flipSort'

interface TopBarProps {
  containers: ContainerItem[]
  activeId: string | null
  detached: DetachedRef[]
  agentContainers: Set<string>
  gatewayOnline: boolean
  sidebarVisible: boolean
  onShowSidebar: () => void
  onOpenNewContainerPopover: (anchor: HTMLElement | null) => void
  onOpenPalette: () => void
  onOpenTheme: (anchor: HTMLElement | null) => void
  onOpenContainerAuth: (c: ContainerItem) => void
  onToast: (msg: string) => void
  onRefresh: () => Promise<void> | void
  /** 点击右上角代理状态点打开「智能体活动与控制」抽屉（可选，未接线时不响应） */
  onOpenAgentDrawer?: () => void
}

interface ContainerDragVisual {
  id: string
  width: number
  height: number
  initLeft: number
  initTop: number
  tornOut: boolean
}

export const TopBar: React.FC<TopBarProps> = ({
  containers,
  activeId,
  detached,
  agentContainers,
  gatewayOnline,
  sidebarVisible,
  onShowSidebar,
  onOpenNewContainerPopover,
  onOpenPalette,
  onOpenTheme,
  onOpenContainerAuth,
  onToast,
  onRefresh,
  onOpenAgentDrawer,
}) => {
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [dragVisual, setDragVisual] = useState<ContainerDragVisual | null>(null)
  const [previewIds, setPreviewIds] = useState<string[] | null>(null)

  const themeBtnRef = useRef<HTMLButtonElement | null>(null)
  const stripRef = useRef<HTMLDivElement | null>(null)
  const ghostRef = useRef<HTMLDivElement | null>(null)
  const ghostPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const previewIdsRef = useRef<string[] | null>(null)
  previewIdsRef.current = previewIds

  const flipBeforeRef = useRef<{
    rects: Map<string, DOMRect>
    skipIds?: Set<string>
    settle?: SettleSpec | null
  } | null>(null)

  const dragCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.()
      dragCleanupRef.current = null
      setBodyDragging(false)
    }
  }, [])

  const isDetachedWin = !!window.fxk.detachedId
  const rawVisibleContainers = useMemo(() => containers.filter((c) => !c.sleeping), [containers])
  const sleepingContainers = useMemo(() => containers.filter((c) => c.sleeping), [containers])

  const visibleContainers = useMemo(() => {
    if (!previewIds) return rawVisibleContainers
    const byId = new Map(rawVisibleContainers.map((c) => [c.id, c]))
    const ordered: ContainerItem[] = []
    for (const cid of previewIds) {
      const item = byId.get(cid)
      if (!item) continue
      ordered.push(item)
      byId.delete(cid)
    }
    for (const rest of byId.values()) ordered.push(rest)
    return ordered
  }, [rawVisibleContainers, previewIds])

  const visibleIdsRef = useRef<string[]>([])
  visibleIdsRef.current = visibleContainers.map((c) => c.id)

  useLayoutEffect(() => {
    const snap = flipBeforeRef.current
    if (!snap) return
    flipBeforeRef.current = null
    playFlipAnimations(stripRef.current, '[data-container-flip-id]', 'data-container-flip-id', snap.rects, {
      skipIds: snap.skipIds,
      settle: snap.settle,
    })
  }, [previewIds, dragVisual?.id])

  const commitRename = async (c: ContainerItem) => {
    const v = renameValue.trim()
    setRenamingId(null)
    if (v && v !== c.name) {
      await window.fxk.renameContainer(c.id, v)
      await onRefresh()
    }
  }

  /** F2：一键新建一次性临时隔离容器（Option+点击 + 触发） */
  const createEphemeralContainer = async (region?: string) => {
    const profile = getRegionProfile(region)
    try {
      await window.fxk.createContainer({
        name: profile ? `${profile.badge} 临时` : '临时容器',
        ephemeral: true,
        region: profile?.id || undefined,
      })
      onToast(profile ? `已新建 ${profile.flag} ${profile.badge} 临时隔离容器` : '已新建临时隔离容器（关闭即销毁）')
      await onRefresh()
    } catch {
      onToast('新建临时容器失败')
    }
  }

  /** 顶栏「+」自绘双栏新建浮层（方案 C） */
  const handleNewContainerPopover = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault()
    e.stopPropagation()
    onOpenNewContainerPopover(e.currentTarget)
  }

  const handleContainerMenu = async (e: React.MouseEvent, c: ContainerItem) => {
    e.preventDefault()
    e.stopPropagation()

    const colorSubmenu: NativeMenuItem[] = [
      ...CONTAINER_COLORS.map((col) => ({
        id: 'color',
        value: col.value,
        label: col.name,
        color: col.value,
        type: 'radio' as const,
        checked: c.color === col.value,
      })),
      ...(c.color ? [{ type: 'separator' as const }, { id: 'color', value: '', label: '恢复自动颜色' }] : []),
    ]

    const curRegion = c.region || ''
    const regionSubmenu: NativeMenuItem[] = [
      {
        id: 'region',
        value: '',
        label: '标准容器（跟随本机）',
        type: 'radio' as const,
        checked: !curRegion,
      },
      { type: 'separator' as const },
      ...REGION_PROFILES.map((p) => ({
        id: 'region',
        value: p.id,
        label: `${p.flag} ${p.label}（${p.locale}）`,
        type: 'radio' as const,
        checked: curRegion === p.id,
      })),
    ]
    const curRegionProfile = getRegionProfile(curRegion)

    const items: NativeMenuItem[] = [
      { id: 'rename', label: '重命名' },
      { label: '标记颜色', submenu: colorSubmenu },
      { label: curRegionProfile ? `地区环境（${curRegionProfile.flag} ${curRegionProfile.badge}）` : '地区环境', submenu: regionSubmenu },
      { id: 'auth', label: (c.hasCertificate || c.hasLogin) ? '账号与证书（已配）' : '账号与证书' },
      { type: 'separator' },
      { id: 'window', label: isDetachedWin ? '收回主窗口' : '在独立窗口打开' },
      { id: 'sleep', label: '隐藏容器' },
      { type: 'separator' },
      { id: 'remove', label: '删除容器' },
    ]

    const picked = await window.fxk.popupMenu(items, { x: e.clientX, y: e.clientY })
    if (!picked) return

    if (picked.id === 'rename') {
      setRenamingId(c.id)
      setRenameValue(c.name)
    } else if (picked.id === 'color') {
      await window.fxk.setContainerColor(c.id, String(picked.value || ''))
      await onRefresh()
    } else if (picked.id === 'region') {
      const next = String(picked.value || '')
      await window.fxk.setContainerRegion(c.id, next)
      const p = getRegionProfile(next)
      onToast(p ? `已切至 ${p.flag} ${p.label} 环境（刷新页面完全生效）` : '已恢复标准容器（跟随本机）')
      await onRefresh()
    } else if (picked.id === 'auth') {
      onOpenContainerAuth(c)
    } else if (picked.id === 'window') {
      if (isDetachedWin) {
        await window.fxk.mergeContainer(c.id)
      } else {
        const r = await window.fxk.detachContainer(c.id)
        if (r?.ok) onToast('已移至独立窗口，关窗即收回')
      }
      await onRefresh()
    } else if (picked.id === 'sleep') {
      const r = await window.fxk.sleepContainer(c.id)
      if (r && r.ok === false) onToast(r.error === 'agent-busy' ? 'Agent 正在操作此容器' : '隐藏失败')
      else onToast(`已隐藏「${c.name}」`)
      await onRefresh()
    } else if (picked.id === 'remove') {
      if (window.confirm(`删除容器「${c.name}」？（可在回收站恢复）`)) {
        const r = await window.fxk.removeContainer(c.id)
        if (r?.ok === false) onToast(r.error || '删除失败')
        else onToast(`已删除「${c.name}」`)
        await onRefresh()
      }
    }
  }

  const handleSleepingMenu = async (e: React.MouseEvent) => {
    e.preventDefault()
    const items: NativeMenuItem[] = sleepingContainers.map((c) => ({
      id: 'wake',
      value: c.id,
      label: c.name,
      color: containerColorOf(c),
    }))
    const picked = await window.fxk.popupMenu(items, { x: e.clientX, y: e.clientY })
    if (picked?.id === 'wake' && typeof picked.value === 'string') {
      await window.fxk.wakeContainer(picked.value)
      await window.fxk.activateContainer(picked.value)
      await onRefresh()
    }
  }

  const handleDetachedMenu = async (e: React.MouseEvent) => {
    e.preventDefault()
    const items: NativeMenuItem[] = [
      ...detached.map((d) => ({ id: 'focus', value: d.id, label: `切换到：${d.name}` })),
      { type: 'separator' },
      ...detached.map((d) => ({ id: 'merge', value: d.id, label: `收回：${d.name}` })),
    ]
    const picked = await window.fxk.popupMenu(items, { x: e.clientX, y: e.clientY })
    if (!picked || typeof picked.value !== 'string') return
    if (picked.id === 'focus') await window.fxk.focusDetached(picked.value)
    else if (picked.id === 'merge') await window.fxk.mergeContainer(picked.value)
  }

  // ==================== 容器条 Pointer + FLIP 横向排序 + 拖出独立窗口 ====================
  const startContainerDrag = (e: React.PointerEvent<HTMLDivElement>, c: ContainerItem) => {
    if (isDetachedWin || renamingId === c.id) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if ((e.target as HTMLElement).closest('input, button')) return

    dragCleanupRef.current?.()
    dragCleanupRef.current = null

    const el = e.currentTarget
    const pointerId = e.pointerId
    const originRect = el.getBoundingClientRect()
    const startX = e.clientX
    const startY = e.clientY
    const grabDX = startX - originRect.left
    const grabDY = startY - originRect.top
    const initialIds = [...visibleIdsRef.current]

    let active = false
    let finished = false
    let tornOut = false
    let lastClientX = startX
    let lastClientY = startY
    let autoScrollRaf: number | null = null

    const FLIP_SEL = '[data-container-flip-id]'

    const updateGhostPosition = (cx: number, cy: number, isTorn: boolean) => {
      const strip = stripRef.current
      const sr = strip?.getBoundingClientRect()
      let gx = cx - grabDX
      let gy = cy - grabDY

      if (!isTorn && sr) {
        // 栏内排序时，纵轴带轻微阻尼贴合轨道感，横轴 1:1 跟手
        const minX = Math.max(2, sr.left - 8)
        const maxX = Math.min(window.innerWidth - originRect.width - 2, sr.right - originRect.width + 8)
        gx = Math.max(minX, Math.min(maxX, gx))
        const dyDamped = Math.max(-5, Math.min(18, (cy - startY) * 0.28))
        gy = originRect.top + dyDamped
      } else {
        gx = Math.max(4, Math.min(window.innerWidth - Math.max(originRect.width, 168) - 4, gx))
        gy = Math.max(4, Math.min(window.innerHeight - 52, gy))
      }

      ghostPosRef.current = { x: gx, y: gy }
      if (ghostRef.current) {
        ghostRef.current.style.transform = `translate3d(${gx.toFixed(1)}px, ${gy.toFixed(1)}px, 0)`
      }
    }

    const evaluateHorizontalHit = (cx: number) => {
      const strip = stripRef.current
      if (!strip) return
      const curIds = previewIdsRef.current || visibleIdsRef.current
      const sr = strip.getBoundingClientRect()
      const pointerX = cx - sr.left + strip.scrollLeft

      const otherIds = curIds.filter((x) => x !== c.id)
      let targetIdx = 0
      for (const oid of otherIds) {
        const oe = strip.querySelector<HTMLElement>(`[data-container-flip-id="${oid}"]`)
        if (oe && pointerX > layoutBoxInContainer(oe, strip).midX) targetIdx++
      }

      const curIdx = curIds.indexOf(c.id)
      if (curIdx < 0 || curIdx === targetIdx) return

      const nextIds = [...curIds]
      nextIds.splice(curIdx, 1)
      nextIds.splice(targetIdx, 0, c.id)

      flipBeforeRef.current = {
        rects: captureFlipRects(strip, FLIP_SEL, 'data-container-flip-id'),
        skipIds: new Set([c.id]),
      }
      previewIdsRef.current = nextIds
      setPreviewIds(nextIds)
    }

    const tickAutoScroll = () => {
      if (finished || !active) {
        autoScrollRaf = null
        return
      }
      const strip = stripRef.current
      if (strip && !tornOut && strip.scrollWidth > strip.clientWidth + 2) {
        const sr = strip.getBoundingClientRect()
        const edge = 44
        let delta = 0
        if (lastClientX < sr.left + edge) {
          const ratio = Math.min(1, (sr.left + edge - lastClientX) / edge)
          delta = -Math.round(4 + 10 * ratio)
        } else if (lastClientX > sr.right - edge) {
          const ratio = Math.min(1, (lastClientX - (sr.right - edge)) / edge)
          delta = Math.round(4 + 10 * ratio)
        }
        if (delta !== 0) {
          const prev = strip.scrollLeft
          strip.scrollLeft += delta
          if (strip.scrollLeft !== prev) {
            evaluateHorizontalHit(lastClientX)
          }
        }
      }
      autoScrollRaf = window.requestAnimationFrame(tickAutoScroll)
    }

    const activate = () => {
      active = true
      try { el.setPointerCapture(pointerId) } catch {}
      setBodyDragging(true)
      ghostPosRef.current = { x: originRect.left, y: originRect.top }
      previewIdsRef.current = initialIds
      setPreviewIds(initialIds)
      setDragVisual({
        id: c.id,
        width: originRect.width,
        height: originRect.height,
        initLeft: originRect.left,
        initTop: originRect.top,
        tornOut: false,
      })
      autoScrollRaf = window.requestAnimationFrame(tickAutoScroll)
    }

    const cleanupListeners = () => {
      if (autoScrollRaf !== null) {
        window.cancelAnimationFrame(autoScrollRaf)
        autoScrollRaf = null
      }
      try {
        if (el.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId)
      } catch {}
      try { window.fxk.dragPreviewStop?.() } catch {}
      window.removeEventListener('pointermove', onPointerMove, true)
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
      window.removeEventListener('keydown', onKeyDown, true)
      setBodyDragging(false)
    }

    const finish = (commit: boolean, upEvent?: PointerEvent) => {
      if (finished) return
      finished = true
      cleanupListeners()
      dragCleanupRef.current = null

      if (!active) return
      suppressNextClick(240)

      const dropPos = ghostPosRef.current
      const strip = stripRef.current

      if (!commit) {
        flipBeforeRef.current = {
          rects: captureFlipRects(strip, FLIP_SEL, 'data-container-flip-id'),
          settle: { id: c.id, fromLeft: dropPos.x, fromTop: dropPos.y, fromScale: 1.03 },
        }
        previewIdsRef.current = null
        setPreviewIds(null)
        setDragVisual(null)
        return
      }

      if (tornOut && !isDetachedWin) {
        previewIdsRef.current = null
        setPreviewIds(null)
        setDragVisual(null)
        // 不传可能失真的渲染层 screenX/Y 时，主进程会直接用 screen.getCursorScreenPoint() 落到当前所在屏幕
        const point =
          upEvent && Number.isFinite(upEvent.screenX) && Number.isFinite(upEvent.screenY)
            ? { x: Math.round(upEvent.screenX - 104), y: Math.round(upEvent.screenY - 26) }
            : undefined
        void (async () => {
          const r = await window.fxk.detachContainer(c.id, point)
          if (r?.ok) await onRefresh()
          else if (r && r.ok === false && !r.cancelled) onToast('拖出窗口失败')
        })()
        return
      }

      const finalIds = previewIdsRef.current || initialIds
      flipBeforeRef.current = {
        rects: captureFlipRects(strip, FLIP_SEL, 'data-container-flip-id'),
        settle: { id: c.id, fromLeft: dropPos.x, fromTop: dropPos.y, fromScale: 1.03 },
      }
      setDragVisual(null)

      // B8：原判定要求 initialIds.length === finalIds.length，拖拽期间容器被增删（长度变化）时
      // 会把合法的顺序改动整段吞掉。改为把 finalIds 对齐到「主进程已提交的顺序」（containers，
      // 不含拖拽预览），过滤未知 id、补齐缺失 id 后逐位比对。
      const committedIds = containers.filter((x) => !x.sleeping).map((x) => x.id)
      const alignedIds: string[] = []
      for (const id of finalIds) if (committedIds.includes(id) && !alignedIds.includes(id)) alignedIds.push(id)
      for (const id of committedIds) if (!alignedIds.includes(id)) alignedIds.push(id)
      const changed =
        alignedIds.length > 1 && alignedIds.some((x, i) => x !== committedIds[i])
      if (changed) {
        void (async () => {
          try {
            await window.fxk.reorderContainers(alignedIds)
            await onRefresh()
          } finally {
            previewIdsRef.current = null
            setPreviewIds(null)
          }
        })()
      } else {
        previewIdsRef.current = null
        setPreviewIds(null)
      }
    }

    const onPointerMove = (ev: PointerEvent) => {
      if (finished) return
      if (active && ev.isTrusted && ev.buttons === 0) {
        finish(true, ev)
        return
      }
      lastClientX = ev.clientX
      lastClientY = ev.clientY

      if (!active) {
        if (ev.buttons === 0) {
          finish(false)
          return
        }
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return
        activate()
      }

      ev.preventDefault()

      const barRect = stripRef.current?.getBoundingClientRect()
      const barBottom = barRect ? barRect.bottom : 38
      // 滞回阈值：向下越过 barBottom+36 进入「拖出独立窗口」，拉回 barBottom+24 以内恢复栏内排序
      const nextTorn = tornOut
        ? ev.clientY > barBottom + 24 || ev.clientY < -10 || ev.clientX < -10 || ev.clientX > window.innerWidth + 10
        : ev.clientY > barBottom + 36 || ev.clientY < -14 || ev.clientX < -16 || ev.clientX > window.innerWidth + 16

      if (nextTorn !== tornOut) {
        tornOut = nextTorn
        setDragVisual((prev) => (prev ? { ...prev, tornOut: nextTorn } : prev))
        if (nextTorn) {
          try {
            window.fxk.dragPreviewStart?.({
              id: c.id,
              name: c.name,
              color: containerColorOf(c),
              x: ev.screenX,
              y: ev.screenY,
            })
          } catch {}
        } else {
          try { window.fxk.dragPreviewStop?.() } catch {}
        }
      }

      if (tornOut) {
        try { window.fxk.dragPreviewMove?.({ x: ev.screenX, y: ev.screenY }) } catch {}
      } else {
        updateGhostPosition(ev.clientX, ev.clientY, false)
        evaluateHorizontalHit(ev.clientX)
      }
    }

    const onPointerUp = (ev: PointerEvent) => finish(true, ev)
    const onPointerCancel = () => finish(false)
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        tornOut = false
        finish(false)
      }
    }

    window.addEventListener('pointermove', onPointerMove, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerCancel, true)
    // 注意：不要监听 window blur 来中止拖出！拖到 WebContentsView 上方或跨到副屏时
    // 主窗口会触发 blur，之前绑了 blur→finish 会直接打断拖出独立窗口。
    window.addEventListener('keydown', onKeyDown, true)

    dragCleanupRef.current = () => {
      finished = true
      cleanupListeners()
    }
  }

  const renderContainerGhost = () => {
    // 拖出态由主进程独立悬浮预览窗（drag-preview.js）接管，避免被 WebContentsView 遮盖并支持跨屏显示
    if (!dragVisual || dragVisual.tornOut) return null
    const c = visibleContainers.find((x) => x.id === dragVisual.id)
    if (!c) return null
    const cc = containerColorOf(c)
    const isActive = c.id === activeId

    return createPortal(
      <div
        ref={ghostRef}
        className="drag-ghost-layer"
        style={{
          minWidth: dragVisual.width,
          height: dragVisual.tornOut ? 'auto' : dragVisual.height,
          transform: `translate3d(${dragVisual.initLeft}px, ${dragVisual.initTop}px, 0)`,
          '--ghost-accent': cc,
        } as React.CSSProperties}
      >
        <div className={`drag-ghost-card c-tab-ghost${isActive ? ' active' : ''}${dragVisual.tornOut ? ' is-detach' : ''}`}>
          <span className="c-dot" style={{ background: cc }} />
          <span className="c-name">{c.name}</span>
          {dragVisual.tornOut && (
            <span className="detach-hint-pill">
              <ExternalLink size={11.5} strokeWidth={1.9} />
              <span>松手新窗口打开</span>
            </span>
          )}
        </div>
      </div>,
      document.body,
    )
  }

  return (
    <header
      className="topbar"
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('button, input, .c-tab')) return
        void window.fxk.toggleMaximize()
      }}
    >
      <div className="traffic-spacer" />

      {!sidebarVisible && (
        <button className="ico-btn sm" title="显示左侧标签栏 (⌘B)" onClick={onShowSidebar}>
          <PanelLeft size={16} strokeWidth={1.6} />
        </button>
      )}

      <div ref={stripRef} className="container-strip">
        {visibleContainers.map((c) => {
          const isActive = c.id === activeId
          const cc = containerColorOf(c)
          const isAgent = agentContainers.has(c.id)
          const isPlaceholder = dragVisual?.id === c.id
          const regionProfile = getRegionProfile(c.region)
          const tabTitle = [
            c.name,
            regionProfile ? `环境: ${formatRegionSummary(c.region)}` : '',
            c.ephemeral ? '临时容器 · 关闭即销毁' : '',
            c.proxy ? `代理: ${c.proxy}` : '',
          ].filter(Boolean).join(' · ')
          return (
            <div
              key={c.id}
              data-container-flip-id={c.id}
              className={`c-tab${isActive ? ' active' : ''}${isAgent ? ' agent-active' : ''}${isPlaceholder ? ' drag-placeholder' : ''}${isPlaceholder && dragVisual?.tornOut ? ' torn-out' : ''}`}
              style={{
                '--item-ccolor': cc,
                ...(c.ephemeral && !isActive
                  ? { borderBottom: '1.5px dashed color-mix(in srgb, currentColor 42%, transparent)' }
                  : {}),
              } as React.CSSProperties}
              onPointerDown={(e) => startContainerDrag(e, c)}
              onClick={() => {
                // 双击重命名时第二次点击会再发一次激活，避免无意义重复激活
                if (c.id !== activeId) void window.fxk.activateContainer(c.id)
              }}
              onDoubleClick={(e) => {
                e.stopPropagation()
                setRenamingId(c.id)
                setRenameValue(c.name)
              }}
              onContextMenu={(e) => void handleContainerMenu(e, c)}
              title={tabTitle}
            >
              <span className="c-dot" style={{ background: cc }} />
              {renamingId === c.id ? (
                <input
                  className="c-rename-input"
                  value={renameValue}
                  autoFocus
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onBlur={() => void commitRename(c)}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.key === 'Enter') void commitRename(c)
                    if (e.key === 'Escape') setRenamingId(null)
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <span className="c-name">{c.name}</span>
              )}
              {regionProfile && renamingId !== c.id && (
                <span
                  title={`地区环境 · ${formatRegionSummary(c.region)}`}
                  style={{
                    flex: 'none',
                    fontSize: 9.5,
                    fontWeight: 700,
                    lineHeight: 1,
                    padding: '2px 4.5px',
                    borderRadius: 999,
                    background: 'color-mix(in srgb, currentColor 12%, transparent)',
                    opacity: 0.82,
                    letterSpacing: 0.3,
                  }}
                >{regionProfile.badge}</span>
              )}
              {c.ephemeral && renamingId !== c.id && (
                <span
                  title="临时容器 · 关闭即销毁"
                  style={{
                    flex: 'none',
                    fontSize: 9.5,
                    fontWeight: 600,
                    lineHeight: 1,
                    padding: '2px 4.5px',
                    borderRadius: 999,
                    border: '1px dashed currentColor',
                    opacity: 0.72,
                    letterSpacing: 0.2,
                  }}
                >临时</span>
              )}
            </div>
          )
        })}

        {isDetachedWin && activeId && (
          <button
            className="c-pill-badge"
            title="将此容器收回主窗口"
            onClick={() => void window.fxk.mergeContainer(activeId)}
          >
            <Merge size={13} strokeWidth={1.7} />
            <span>收回主窗口</span>
          </button>
        )}

        {!isDetachedWin && (
          <button
            className="ico-btn sm"
            title="一键新建容器（美区 / 标准 / 临时；Option+点击直建临时容器）"
            onClick={(e) => {
              if (e.altKey) {
                e.preventDefault()
                void createEphemeralContainer()
                return
              }
              handleNewContainerPopover(e)
            }}
            onContextMenu={(e) => {
              handleNewContainerPopover(e)
            }}
          >
            <Plus size={15} strokeWidth={1.75} />
          </button>
        )}

        {!isDetachedWin && sleepingContainers.length > 0 && (
          <button
            className="c-pill-badge"
            title="已隐藏的容器"
            onClick={(e) => void handleSleepingMenu(e)}
          >
            <EyeOff size={13} strokeWidth={1.6} />
            <span>已隐藏 {sleepingContainers.length}</span>
          </button>
        )}

        {!isDetachedWin && detached.length > 0 && (
          <button
            className="c-pill-badge"
            title="独立窗口中的容器"
            onClick={(e) => void handleDetachedMenu(e)}
          >
            <ExternalLink size={13} strokeWidth={1.6} />
            <span>独立窗口 {detached.length}</span>
          </button>
        )}
      </div>

      <div className="topbar-tools">
        <button className="ico-btn sm" title="搜索所有标签页 (⇧⌘A)" onClick={onOpenPalette}>
          <Search size={15} strokeWidth={1.65} />
        </button>
        <button
          ref={themeBtnRef}
          className="ico-btn sm"
          title="外观与主题"
          onClick={() => onOpenTheme(themeBtnRef.current)}
        >
          <Palette size={15} strokeWidth={1.65} />
        </button>
        <button
          className="ico-btn sm"
          style={{ width: 22, height: 22 }}
          title="查看智能体活动与控制"
          onClick={() => onOpenAgentDrawer?.()}
        >
          <span
            className={`gw-indicator${gatewayOnline ? ' online' : ''}`}
            style={{ margin: 0 }}
            title={gatewayOnline ? 'Agent 网关运行中' : 'Agent 网关未就绪'}
          />
        </button>
      </div>

      {renderContainerGhost()}
    </header>
  )
}
