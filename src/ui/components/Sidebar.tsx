import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Plus,
  X,
  Globe,
  Loader2,
  Moon,
  CloudDownload,
  ChevronRight,
  ChevronDown,
  CopyX,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
} from 'lucide-react'
import type { ContainerItem, GroupItem, GroupRule, GroupShortcut, NativeMenuItem, TabItem } from '../types/fxk'
import type { PromptDialogState } from '../store/useBrowserStore'
import { GROUP_COLORS, cleanTabTitle, containerColorOf, inkForBg } from '../constants/themes'
import {
  DRAG_THRESHOLD_PX,
  captureFlipRects,
  layoutBoxInContainer,
  playFlipAnimations,
  setBodyDragging,
  suppressNextClick,
  type SettleSpec,
} from '../utils/flipSort'

interface SidebarProps {
  container: ContainerItem | null
  activeTabId: string | null
  splitTabId: string | null
  visible: boolean
  rail: boolean
  width: number
  stripTitleBadge: boolean
  groupRules: GroupRule[]
  loadingTabs: Set<string>
  frozenTabs: Set<string>
  recycledTabs: Set<string>
  sleepSavedMB: number
  agentTabs: Set<string>
  onToggleRail: () => void
  onWidthChange: (w: number) => void
  onCloseTab: (containerId: string, tabId: string) => void
  onSetSplitTab: (tabId: string | null) => void
  onOpenGroupShortcuts: (anchor: HTMLElement | null, group: GroupItem, shortcuts: GroupShortcut[]) => void
  onPrompt: (cfg: PromptDialogState) => void
  onSleepAll: () => void
  onWakeAll: () => void
  onRefresh: () => Promise<void> | void
  onToast: (msg: string) => void
}

type SidebarDragMode = 'tab' | 'pinned' | 'group'

interface SidebarDragVisual {
  mode: SidebarDragMode
  id: string
  width: number
  height: number
  initLeft: number
  initTop: number
  groupColor?: string
  hoverCollapsedGroupId: string | null
}

function buildTabOrderPayload(allTabs: TabItem[], groupList: GroupItem[]) {
  const validGroupIds = new Set(groupList.map((g) => g.id))
  const pinned = allTabs.filter((t) => t.pinned)
  const normal = allTabs.filter((t) => !t.pinned)
  return [
    ...pinned.map((t) => ({ id: t.id, groupId: null as string | null, pinned: true })),
    ...groupList.flatMap((g) =>
      normal
        .filter((t) => t.groupId === g.id)
        .map((t) => ({ id: t.id, groupId: g.id as string | null, pinned: false })),
    ),
    ...normal
      .filter((t) => !t.groupId || !validGroupIds.has(t.groupId))
      .map((t) => ({ id: t.id, groupId: null as string | null, pinned: false })),
  ]
}

function reorderNormalTabs(
  allTabs: TabItem[],
  groupList: GroupItem[],
  dragTabId: string,
  targetGroupId: string | null,
  targetIndex: number,
): TabItem[] | null {
  const validGroupIds = new Set(groupList.map((g) => g.id))
  const pinned = allTabs.filter((t) => t.pinned)
  const normal = allTabs.filter((t) => !t.pinned)
  const dragged = normal.find((t) => t.id === dragTabId)
  if (!dragged) return null

  const curGroupId = dragged.groupId && validGroupIds.has(dragged.groupId) ? dragged.groupId : null
  const curZone = normal.filter((t) => {
    const gid = t.groupId && validGroupIds.has(t.groupId) ? t.groupId : null
    return gid === curGroupId
  })
  const curIdx = curZone.findIndex((t) => t.id === dragTabId)
  const clampedTargetIdx = Math.max(0, targetIndex)
  if (curGroupId === targetGroupId && curIdx === clampedTargetIdx) return null

  const updatedDragged: TabItem = { ...dragged, groupId: targetGroupId, pinned: false }
  const others = normal.filter((t) => t.id !== dragTabId)

  const nextNormal: TabItem[] = []
  for (const g of groupList) {
    const members = others.filter((t) => t.groupId === g.id)
    if (targetGroupId === g.id) {
      const idx = Math.min(clampedTargetIdx, members.length)
      members.splice(idx, 0, updatedDragged)
    }
    nextNormal.push(...members)
  }

  const loose = others.filter((t) => !t.groupId || !validGroupIds.has(t.groupId))
  if (targetGroupId === null) {
    const idx = Math.min(clampedTargetIdx, loose.length)
    loose.splice(idx, 0, updatedDragged)
  }
  nextNormal.push(...loose)

  return [...pinned, ...nextNormal]
}

function reorderPinnedTabs(allTabs: TabItem[], dragTabId: string, targetIndex: number): TabItem[] | null {
  const pinned = allTabs.filter((t) => t.pinned)
  const normal = allTabs.filter((t) => !t.pinned)
  const fromIdx = pinned.findIndex((t) => t.id === dragTabId)
  if (fromIdx < 0) return null
  const toIdx = Math.max(0, Math.min(pinned.length - 1, targetIndex))
  if (fromIdx === toIdx) return null
  const nextPinned = [...pinned]
  const [moved] = nextPinned.splice(fromIdx, 1)
  nextPinned.splice(toIdx, 0, moved)
  return [...nextPinned, ...normal]
}

export const Sidebar: React.FC<SidebarProps> = ({
  container,
  activeTabId,
  splitTabId,
  visible,
  rail,
  width,
  stripTitleBadge,
  groupRules,
  loadingTabs,
  frozenTabs,
  recycledTabs,
  sleepSavedMB,
  agentTabs,
  onToggleRail,
  onWidthChange,
  onCloseTab,
  onSetSplitTab,
  onOpenGroupShortcuts,
  onPrompt,
  onSleepAll,
  onWakeAll,
  onRefresh,
  onToast,
}) => {
  const [resizing, setResizing] = useState(false)
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null)
  const [renameVal, setRenameVal] = useState('')

  // B8：标签拖入折叠分组后，给分组头一个短暂高亮脉冲，明确「已放进去」的落位反馈
  const [pulseGroupId, setPulseGroupId] = useState<string | null>(null)
  const pulseTimerRef = useRef<number | null>(null)

  const [dragVisual, setDragVisual] = useState<SidebarDragVisual | null>(null)
  const [previewTabs, setPreviewTabs] = useState<TabItem[] | null>(null)
  const [previewGroups, setPreviewGroups] = useState<GroupItem[] | null>(null)

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const pinnedGridRef = useRef<HTMLDivElement | null>(null)
  const ghostRef = useRef<HTMLDivElement | null>(null)
  const ghostPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })

  const flipBeforeRef = useRef<{
    root: HTMLElement | null
    selector: string
    idAttr: string
    rects: Map<string, DOMRect>
    skipIds?: Set<string>
    settle?: SettleSpec | null
  } | null>(null)

  const previewTabsRef = useRef<TabItem[] | null>(null)
  const previewGroupsRef = useRef<GroupItem[] | null>(null)
  previewTabsRef.current = previewTabs
  previewGroupsRef.current = previewGroups

  const dragCleanupRef = useRef<(() => void) | null>(null)

  // 切换容器时清理未完成的拖拽状态与乐观顺序
  useEffect(() => {
    dragCleanupRef.current?.()
    dragCleanupRef.current = null
    setDragVisual(null)
    setPreviewTabs(null)
    setPreviewGroups(null)
    setBodyDragging(false)
  }, [container?.id])

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current)
      pulseTimerRef.current = null
      dragCleanupRef.current?.()
      dragCleanupRef.current = null
      setBodyDragging(false)
    }
  }, [])

  // 合并后台实时更新的标题/图标，同时保持拖拽中的乐观顺序和分组归属
  const tabs = useMemo(() => {
    const src = container?.tabs || []
    if (!previewTabs) return src
    const byId = new Map(src.map((t) => [t.id, t]))
    const merged: TabItem[] = []
    for (const pt of previewTabs) {
      const live = byId.get(pt.id)
      if (!live) continue
      merged.push({ ...live, groupId: pt.groupId, pinned: pt.pinned })
      byId.delete(pt.id)
    }
    for (const rest of byId.values()) merged.push(rest)
    return merged
  }, [container?.tabs, previewTabs])

  const groups = useMemo(() => {
    const src = container?.groups || []
    if (!previewGroups) return src
    const byId = new Map(src.map((g) => [g.id, g]))
    const merged: GroupItem[] = []
    for (const pg of previewGroups) {
      const live = byId.get(pg.id)
      if (!live) continue
      merged.push(live)
      byId.delete(pg.id)
    }
    for (const rest of byId.values()) merged.push(rest)
    return merged
  }, [container?.groups, previewGroups])

  const tabsRef = useRef<TabItem[]>(tabs)
  const groupsRef = useRef<GroupItem[]>(groups)
  const containerRef = useRef<ContainerItem | null>(container)
  tabsRef.current = tabs
  groupsRef.current = groups
  containerRef.current = container

  // 每次乐观顺序更新或松手落位后，在绘制前执行 GPU FLIP 让位/落位动画
  useLayoutEffect(() => {
    const snap = flipBeforeRef.current
    if (!snap) return
    flipBeforeRef.current = null
    playFlipAnimations(snap.root, snap.selector, snap.idAttr, snap.rects, {
      skipIds: snap.skipIds,
      settle: snap.settle,
    })
  }, [previewTabs, previewGroups, dragVisual?.id])

  if (!visible) return null

  const pinnedTabs = tabs.filter((t) => t.pinned)
  const normalTabs = tabs.filter((t) => !t.pinned)
  const groupedIds = new Set(groups.map((g) => g.id))
  const looseTabs = normalTabs.filter((t) => !t.groupId || !groupedIds.has(t.groupId))
  const containerColor = containerColorOf(container)

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault()
    setResizing(true)
    const startX = e.clientX
    const startW = width
    const onMove = (ev: MouseEvent) => {
      onWidthChange(Math.max(168, Math.min(380, startW + (ev.clientX - startX))))
    }
    const onUp = () => {
      setResizing(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const commitGroupRename = async (g: GroupItem) => {
    const next = renameVal.trim()
    setRenamingGroupId(null)
    if (container && next && next !== g.name) {
      await window.fxk.renameGroup(container.id, g.id, next)
      await onRefresh()
    }
  }

  const openNewGroupPrompt = (tabId?: string) => {
    if (!container) return
    const cid = container.id
    onPrompt({
      title: '新建分组',
      placeholder: '分组名称',
      initialValue: '',
      confirmLabel: '创建',
      onSubmit: async (name) => {
        if (!name.trim()) return
        await window.fxk.createGroup(cid, name.trim(), tabId)
        await onRefresh()
      },
    })
  }

  const handleTabMenu = async (e: React.MouseEvent, t: TabItem) => {
    e.preventDefault()
    e.stopPropagation()
    if (!container) return
    const isFrozen = frozenTabs.has(t.id)
    const groupSubmenu: NativeMenuItem[] = [
      ...groups.map((g) => ({
        id: 'move-group',
        value: g.id,
        label: g.name,
        color: g.color || '#3b82f6',
        type: 'radio' as const,
        checked: t.groupId === g.id,
      })),
      ...(groups.length ? [{ type: 'separator' as const }] : []),
      { id: 'new-group', label: '新建分组…' },
      ...(t.groupId ? [{ id: 'move-group', value: '', label: '移出分组' }] : []),
    ]

    const items: NativeMenuItem[] = [
      { id: 'reload', label: '重新加载' },
      { id: 'duplicate', label: '复制' },
      { id: 'pin', label: t.pinned ? '取消固定' : '固定' },
      { id: 'split', label: splitTabId === t.id ? '取消分屏' : '分屏打开' },
      { type: 'separator' },
      { label: '移入分组', submenu: groupSubmenu },
      { id: 'sleep', label: isFrozen ? '唤醒' : '休眠' },
      { type: 'separator' },
      { id: 'close', label: '关闭' },
    ]

    const picked = await window.fxk.popupMenu(items, { x: e.clientX, y: e.clientY })
    if (!picked) return

    if (picked.id === 'reload') await window.fxk.reload(container.id, t.id)
    else if (picked.id === 'duplicate') await window.fxk.duplicateTab(container.id, t.id)
    else if (picked.id === 'pin') await window.fxk.togglePin(container.id, t.id)
    else if (picked.id === 'split') onSetSplitTab(splitTabId === t.id ? null : t.id)
    else if (picked.id === 'move-group') {
      await window.fxk.moveTabToGroup(container.id, t.id, picked.value ? String(picked.value) : null)
    } else if (picked.id === 'new-group') {
      openNewGroupPrompt(t.id)
      return
    } else if (picked.id === 'sleep') {
      if (isFrozen) await window.fxk.wakeTab(t.id)
      else await window.fxk.sleepTab(t.id)
    } else if (picked.id === 'close') {
      onCloseTab(container.id, t.id)
    }
    await onRefresh()
  }

  const handleGroupMenu = async (e: React.MouseEvent, g: GroupItem) => {
    e.preventDefault()
    e.stopPropagation()
    if (!container) return
    const colorSubmenu: NativeMenuItem[] = GROUP_COLORS.map((col) => ({
      id: 'color',
      value: col.value,
      label: col.name,
      color: col.value,
      type: 'radio' as const,
      checked: g.color === col.value,
    }))
    const items: NativeMenuItem[] = [
      { id: 'rename', label: '重命名' },
      { label: '颜色', submenu: colorSubmenu },
      { id: 'toggle', label: g.collapsed ? '展开' : '折叠' },
      // 2026-11-30 鱼仔：分组头的「+」按钮删除，在组内新建页签的入口保留到右键菜单，能力不丢。
      { id: 'new-tab-in-group', label: '新建标签页' },
      { type: 'separator' },
      { id: 'ungroup', label: '解散分组' },
      { id: 'delete', label: '关闭分组' },
    ]
    const picked = await window.fxk.popupMenu(items, { x: e.clientX, y: e.clientY })
    if (!picked) return
    if (picked.id === 'rename') {
      setRenamingGroupId(g.id)
      setRenameVal(g.name)
      return
    } else if (picked.id === 'color') {
      await window.fxk.setGroupColor(container.id, g.id, String(picked.value || ''))
    } else if (picked.id === 'toggle') {
      await window.fxk.toggleGroup(container.id, g.id)
    } else if (picked.id === 'new-tab-in-group') {
      await window.fxk.newTab(container.id, '', { groupId: g.id })
    } else if (picked.id === 'ungroup') {
      await window.fxk.deleteGroup(container.id, g.id, false)
    } else if (picked.id === 'delete') {
      await window.fxk.deleteGroup(container.id, g.id, true)
    }
    await onRefresh()
  }

  const handleBlankMenu = async (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('.v-tab, .pinned-tile, .tab-group-head, .group-rail-head')) return
    e.preventDefault()
    if (!container) return
    const items: NativeMenuItem[] = [
      { id: 'new-tab', label: '新建标签页' },
      { id: 'new-group', label: '新建分组…' },
      { type: 'separator' },
      { id: 'reload-all', label: '刷新全部' },
      { id: 'sleep-all', label: '休眠后台' },
    ]
    const picked = await window.fxk.popupMenu(items, { x: e.clientX, y: e.clientY })
    if (!picked) return
    if (picked.id === 'new-tab') await window.fxk.newTab(container.id, '')
    else if (picked.id === 'new-group') {
      openNewGroupPrompt()
      return
    } else if (picked.id === 'reload-all') {
      const n = await window.fxk.reloadAll(container.id)
      onToast(`已刷新 ${n} 个标签页`)
    } else if (picked.id === 'sleep-all') {
      onSleepAll()
    }
    await onRefresh()
  }

  // ==================== 统一 Pointer + FLIP 丝滑拖拽排序 ====================
  // 落位脉冲：临时给分组头加 380ms 的描边 + 轻微放大，随 setTimeout 自动退场
  const pulseGroup = (gid: string | null) => {
    if (!gid) return
    setPulseGroupId(gid)
    if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current)
    pulseTimerRef.current = window.setTimeout(() => {
      setPulseGroupId(null)
      pulseTimerRef.current = null
    }, 380)
  }

  const startPointerSort = (
    e: React.PointerEvent<HTMLElement>,
    mode: SidebarDragMode,
    id: string,
    groupColor?: string,
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if ((e.target as HTMLElement).closest('button.v-tab-close, .group-head-ops, input')) return
    if (!container) return

    dragCleanupRef.current?.()
    dragCleanupRef.current = null

    const el = e.currentTarget
    const pointerId = e.pointerId
    const startX = e.clientX
    const startY = e.clientY
    const originRect = el.getBoundingClientRect()
    const grabDX = startX - originRect.left
    const grabDY = startY - originRect.top

    const initialTabsSnapshot = tabsRef.current.map((t) => ({ ...t }))
    const initialGroupsSnapshot = groupsRef.current.map((g) => ({ ...g }))

    let active = false
    let finished = false
    let hoverCollapsedId: string | null = null
    let lastClientX = startX
    let lastClientY = startY
    let autoScrollRaf: number | null = null

    const TAB_FLIP_SEL = '[data-tab-flip-id]'
    const GROUP_FLIP_SEL = '[data-group-flip-id]'
    const PINNED_FLIP_SEL = '[data-pinned-flip-id]'

    const updateGhostPosition = (cx: number, cy: number) => {
      let gx = originRect.left
      let gy = cy - grabDY
      if (mode === 'pinned') {
        const grid = pinnedGridRef.current
        if (grid) {
          const gr = grid.getBoundingClientRect()
          gx = Math.max(gr.left - 4, Math.min(gr.right - originRect.width + 4, cx - grabDX))
          gy = Math.max(gr.top - 4, Math.min(gr.bottom - originRect.height + 4, cy - grabDY))
        } else {
          gx = cx - grabDX
        }
      } else {
        const sc = scrollRef.current
        if (sc) {
          const sr = sc.getBoundingClientRect()
          const minY = sr.top - 2
          const maxY = Math.max(minY, sr.bottom - originRect.height + 2)
          gy = Math.max(minY, Math.min(maxY, gy))
        }
      }
      ghostPosRef.current = { x: gx, y: gy }
      if (ghostRef.current) {
        ghostRef.current.style.transform = `translate3d(${gx.toFixed(1)}px, ${gy.toFixed(1)}px, 0)`
      }
    }

    const evaluateNormalTabHit = (cy: number) => {
      const sc = scrollRef.current
      if (!sc) return
      const curTabs = previewTabsRef.current || tabsRef.current
      const curGroups = groupsRef.current
      const sr = sc.getBoundingClientRect()
      const pointerY = cy - sr.top + sc.scrollTop

      // 收集每个分组的纯布局位置（不受 FLIP transform 影响）
      const groupMetas: Array<{
        g: GroupItem
        groupBox: ReturnType<typeof layoutBoxInContainer>
        headBox: ReturnType<typeof layoutBoxInContainer>
        tabBoxes: Array<{ tab: TabItem; box: ReturnType<typeof layoutBoxInContainer> }>
      }> = []

      for (const g of curGroups) {
        const groupEl = sc.querySelector<HTMLElement>(`[data-group-id="${g.id}"]`)
        const headEl = sc.querySelector<HTMLElement>(`[data-group-head-id="${g.id}"]`)
        if (!groupEl || !headEl) continue
        const groupBox = layoutBoxInContainer(groupEl, sc)
        const headBox = layoutBoxInContainer(headEl, sc)
        const tabBoxes: Array<{ tab: TabItem; box: ReturnType<typeof layoutBoxInContainer> }> = []
        if (!g.collapsed) {
          const members = curTabs.filter((t) => !t.pinned && t.groupId === g.id && t.id !== id)
          for (const mt of members) {
            const te = sc.querySelector<HTMLElement>(`[data-tab-row-id="${mt.id}"]`)
            if (te) tabBoxes.push({ tab: mt, box: layoutBoxInContainer(te, sc) })
          }
        }
        groupMetas.push({ g, groupBox, headBox, tabBoxes })
      }

      // 先检测是否正悬停在某个「已折叠分组」的标题上
      let nextHoverCollapsed: string | null = null
      for (const gm of groupMetas) {
        if (gm.g.collapsed && pointerY >= gm.headBox.top + 3 && pointerY <= gm.headBox.bottom - 3) {
          nextHoverCollapsed = gm.g.id
          break
        }
      }
      if (nextHoverCollapsed !== hoverCollapsedId) {
        hoverCollapsedId = nextHoverCollapsed
        setDragVisual((prev) => (prev ? { ...prev, hoverCollapsedGroupId: nextHoverCollapsed } : prev))
      }
      if (nextHoverCollapsed) return

      // 判定落点所属区域：某个展开的分组，或底部未分组区
      let targetGroupId: string | null = null
      let targetIndex = 0
      const expandedMetas = groupMetas.filter((m) => !m.g.collapsed)

      let matchedGroup = false
      for (let i = 0; i < expandedMetas.length; i++) {
        const gm = expandedMetas[i]
        const nextGm = expandedMetas[i + 1]
        // 若有下一个展开分组，以它的组头中线为分界；若是最后一个展开分组，以该组底边 + 6px 为界进入未分组区
        const boundaryBottom = nextGm ? nextGm.headBox.midY : gm.groupBox.bottom + 6
        if (pointerY < boundaryBottom) {
          targetGroupId = gm.g.id
          let idx = 0
          for (const tb of gm.tabBoxes) {
            if (pointerY > tb.box.midY) idx++
          }
          targetIndex = idx
          matchedGroup = true
          break
        }
      }

      if (!matchedGroup) {
        targetGroupId = null
        const validGids = new Set(curGroups.map((g) => g.id))
        const otherLoose = curTabs.filter(
          (t) => !t.pinned && t.id !== id && (!t.groupId || !validGids.has(t.groupId)),
        )
        let idx = 0
        for (const lt of otherLoose) {
          const te = sc.querySelector<HTMLElement>(`[data-tab-row-id="${lt.id}"]`)
          if (te && pointerY > layoutBoxInContainer(te, sc).midY) idx++
        }
        targetIndex = idx
      }

      const nextTabs = reorderNormalTabs(curTabs, curGroups, id, targetGroupId, targetIndex)
      if (!nextTabs) return

      flipBeforeRef.current = {
        root: sc,
        selector: TAB_FLIP_SEL,
        idAttr: 'data-tab-flip-id',
        rects: captureFlipRects(sc, TAB_FLIP_SEL, 'data-tab-flip-id'),
        skipIds: new Set([`tab:${id}`]),
      }
      previewTabsRef.current = nextTabs
      setPreviewTabs(nextTabs)
    }

    const evaluatePinnedHit = (cx: number, cy: number) => {
      const grid = pinnedGridRef.current
      if (!grid) return
      const curTabs = previewTabsRef.current || tabsRef.current
      const curPinned = curTabs.filter((t) => t.pinned)
      const gr = grid.getBoundingClientRect()
      const px = cx - gr.left
      const py = cy - gr.top

      let bestIdx = -1
      let bestDist = Infinity
      curPinned.forEach((pt, idx) => {
        const te = grid.querySelector<HTMLElement>(`[data-pinned-id="${pt.id}"]`)
        if (!te) return
        const box = layoutBoxInContainer(te, grid)
        if (px >= box.left && px <= box.right && py >= box.top && py <= box.bottom) {
          bestIdx = idx
          bestDist = -1
          return
        }
        if (bestDist >= 0) {
          const dist = Math.hypot(px - box.midX, py - box.midY)
          if (dist < bestDist) {
            bestDist = dist
            bestIdx = idx
          }
        }
      })

      if (bestIdx < 0) return
      const nextTabs = reorderPinnedTabs(curTabs, id, bestIdx)
      if (!nextTabs) return

      flipBeforeRef.current = {
        root: grid,
        selector: PINNED_FLIP_SEL,
        idAttr: 'data-pinned-flip-id',
        rects: captureFlipRects(grid, PINNED_FLIP_SEL, 'data-pinned-flip-id'),
        skipIds: new Set([id]),
      }
      previewTabsRef.current = nextTabs
      setPreviewTabs(nextTabs)
    }

    const evaluateGroupHit = (cy: number) => {
      const sc = scrollRef.current
      if (!sc) return
      const curGroups = previewGroupsRef.current || groupsRef.current
      const sr = sc.getBoundingClientRect()
      const pointerY = cy - sr.top + sc.scrollTop

      const otherGroups = curGroups.filter((g) => g.id !== id)
      let targetIdx = 0
      for (const og of otherGroups) {
        const ge = sc.querySelector<HTMLElement>(`[data-group-id="${og.id}"]`)
        if (ge && pointerY > layoutBoxInContainer(ge, sc).midY) targetIdx++
      }

      const curIdx = curGroups.findIndex((g) => g.id === id)
      if (curIdx < 0 || curIdx === targetIdx) return

      const nextGroups = [...curGroups]
      const [moved] = nextGroups.splice(curIdx, 1)
      nextGroups.splice(targetIdx, 0, moved)

      flipBeforeRef.current = {
        root: sc,
        selector: GROUP_FLIP_SEL,
        idAttr: 'data-group-flip-id',
        rects: captureFlipRects(sc, GROUP_FLIP_SEL, 'data-group-flip-id'),
        skipIds: new Set([`group:${id}`]),
      }
      previewGroupsRef.current = nextGroups
      setPreviewGroups(nextGroups)
    }

    const runHitTest = (cx: number, cy: number) => {
      if (mode === 'tab') evaluateNormalTabHit(cy)
      else if (mode === 'pinned') evaluatePinnedHit(cx, cy)
      else evaluateGroupHit(cy)
    }

    const tickAutoScroll = () => {
      if (finished || !active || mode === 'pinned') {
        autoScrollRaf = null
        return
      }
      const sc = scrollRef.current
      if (sc) {
        const sr = sc.getBoundingClientRect()
        const edge = 36
        let delta = 0
        if (lastClientY < sr.top + edge) {
          const ratio = Math.min(1, (sr.top + edge - lastClientY) / edge)
          delta = -Math.round(4 + 10 * ratio)
        } else if (lastClientY > sr.bottom - edge) {
          const ratio = Math.min(1, (lastClientY - (sr.bottom - edge)) / edge)
          delta = Math.round(4 + 10 * ratio)
        }
        if (delta !== 0) {
          const prevTop = sc.scrollTop
          sc.scrollTop += delta
          if (sc.scrollTop !== prevTop) {
            runHitTest(lastClientX, lastClientY)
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
      if (mode === 'group') {
        previewGroupsRef.current = initialGroupsSnapshot
        setPreviewGroups(initialGroupsSnapshot)
      } else {
        previewTabsRef.current = initialTabsSnapshot
        setPreviewTabs(initialTabsSnapshot)
      }
      setDragVisual({
        mode,
        id,
        width: originRect.width,
        height: originRect.height,
        initLeft: originRect.left,
        initTop: originRect.top,
        groupColor,
        hoverCollapsedGroupId: null,
      })
      if (mode !== 'pinned') {
        autoScrollRaf = window.requestAnimationFrame(tickAutoScroll)
      }
    }

    const cleanupListeners = () => {
      if (autoScrollRaf !== null) {
        window.cancelAnimationFrame(autoScrollRaf)
        autoScrollRaf = null
      }
      try {
        if (el.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId)
      } catch {}
      window.removeEventListener('pointermove', onPointerMove, true)
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
      window.removeEventListener('keydown', onKeyDown, true)
      setBodyDragging(false)
    }

    const finish = (commit: boolean) => {
      if (finished) return
      finished = true
      cleanupListeners()
      dragCleanupRef.current = null

      if (!active) return
      suppressNextClick(240)

      const activeCid = containerRef.current?.id
      const dropPos = ghostPosRef.current

      if (!commit) {
        // Esc / cancel：丝滑弹回原位
        const root = mode === 'pinned' ? pinnedGridRef.current : scrollRef.current
        const sel = mode === 'pinned' ? PINNED_FLIP_SEL : mode === 'group' ? GROUP_FLIP_SEL : TAB_FLIP_SEL
        const attr = mode === 'pinned' ? 'data-pinned-flip-id' : mode === 'group' ? 'data-group-flip-id' : 'data-tab-flip-id'
        const settleId = mode === 'pinned' ? id : mode === 'group' ? `group:${id}` : `tab:${id}`
        flipBeforeRef.current = {
          root,
          selector: sel,
          idAttr: attr,
          rects: captureFlipRects(root, sel, attr),
          settle: { id: settleId, fromLeft: dropPos.x, fromTop: dropPos.y, fromScale: 1.028 },
        }
        previewTabsRef.current = null
        previewGroupsRef.current = null
        setPreviewTabs(null)
        setPreviewGroups(null)
        setDragVisual(null)
        return
      }

      if (mode === 'group') {
        const finalGroups = previewGroupsRef.current || groupsRef.current
        const sc = scrollRef.current
        flipBeforeRef.current = {
          root: sc,
          selector: GROUP_FLIP_SEL,
          idAttr: 'data-group-flip-id',
          rects: captureFlipRects(sc, GROUP_FLIP_SEL, 'data-group-flip-id'),
          settle: { id: `group:${id}`, fromLeft: dropPos.x, fromTop: dropPos.y, fromScale: 1.025 },
        }
        setDragVisual(null)

        const origIds = initialGroupsSnapshot.map((g) => g.id)
        const nextIds = finalGroups.map((g) => g.id)
        const changed = origIds.length === nextIds.length && origIds.some((x, i) => x !== nextIds[i])
        if (activeCid && changed) {
          void (async () => {
            try {
              await window.fxk.reorderGroups(activeCid, nextIds)
              await onRefresh()
            } finally {
              previewGroupsRef.current = null
              setPreviewGroups(null)
            }
          })()
        } else {
          previewGroupsRef.current = null
          setPreviewGroups(null)
        }
        return
      }

      // tab 或 pinned 提交
      let finalTabs = previewTabsRef.current || tabsRef.current
      const curGroups = groupsRef.current

      // 若落在「已折叠分组」上，直接并入该分组末尾
      if (mode === 'tab' && hoverCollapsedId) {
        const targetGroupMembers = finalTabs.filter((t) => !t.pinned && t.groupId === hoverCollapsedId && t.id !== id)
        const movedInto = reorderNormalTabs(finalTabs, curGroups, id, hoverCollapsedId, targetGroupMembers.length)
        if (movedInto) {
          finalTabs = movedInto
          previewTabsRef.current = finalTabs
          setPreviewTabs(finalTabs)
        }
        // 不论是否改变了顺序，只要松手在折叠分组头上就给一次落位脉冲
        pulseGroup(hoverCollapsedId)
      }

      const root = mode === 'pinned' ? pinnedGridRef.current : scrollRef.current
      const sel = mode === 'pinned' ? PINNED_FLIP_SEL : TAB_FLIP_SEL
      const attr = mode === 'pinned' ? 'data-pinned-flip-id' : 'data-tab-flip-id'
      const settleId = mode === 'pinned' ? id : `tab:${id}`
      flipBeforeRef.current = {
        root,
        selector: sel,
        idAttr: attr,
        rects: captureFlipRects(root, sel, attr),
        settle: hoverCollapsedId
          ? null
          : { id: settleId, fromLeft: dropPos.x, fromTop: dropPos.y, fromScale: 1.028 },
      }
      setDragVisual(null)

      const origOrder = buildTabOrderPayload(initialTabsSnapshot, curGroups)
      const nextOrder = buildTabOrderPayload(finalTabs, curGroups)
      const changed =
        origOrder.length !== nextOrder.length ||
        origOrder.some(
          (o, i) => o.id !== nextOrder[i].id || o.groupId !== nextOrder[i].groupId || o.pinned !== nextOrder[i].pinned,
        )

      if (activeCid && changed) {
        void (async () => {
          try {
            const res = await window.fxk.reorderTabs(activeCid, nextOrder)
            await onRefresh()
            if (res && typeof res === 'object' && res.locked && res.locked > 0) {
              onToast(`有 ${res.locked} 个页签命中自动分组规则，已弹回对应分组（可在设置切换为手动分组）`)
            }
          } finally {
            previewTabsRef.current = null
            setPreviewTabs(null)
          }
        })()
      } else {
        previewTabsRef.current = null
        setPreviewTabs(null)
      }
    }

    const onPointerMove = (ev: PointerEvent) => {
      if (finished) return
      if (active && ev.isTrusted && ev.buttons === 0) {
        finish(true)
        return
      }
      lastClientX = ev.clientX
      lastClientY = ev.clientY

      if (!active) {
        if (ev.buttons === 0) {
          finish(false)
          return
        }
        const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY)
        if (dist < DRAG_THRESHOLD_PX) return
        activate()
      }

      ev.preventDefault()
      updateGhostPosition(ev.clientX, ev.clientY)
      runHitTest(ev.clientX, ev.clientY)
    }

    const onPointerUp = () => finish(true)
    const onPointerCancel = () => finish(false)
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        finish(false)
      }
    }

    window.addEventListener('pointermove', onPointerMove, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerCancel, true)
    // 注意：不要监听 window blur 来中止拖拽！右侧 WebContentsView 页面加载/聚焦时
    // 会触发主壳 window blur，之前绑了 blur→finish(true) 会直接打断正在进行的拖拽排序。
    // 鼠标在窗外松开由 setPointerCapture + onPointerMove 的 ev.buttons===0 兜底。
    window.addEventListener('keydown', onKeyDown, true)

    dragCleanupRef.current = () => {
      finished = true
      cleanupListeners()
    }
  }

  const shortcutsForGroup = (g: GroupItem): GroupShortcut[] => {
    const own = Array.isArray(g.shortcuts) ? g.shortcuts.filter((x) => x && x.url) : []
    if (own.length) return own
    const rule = groupRules.find((r) => (g.ruleId && r.id === g.ruleId) || r.name === g.name)
    return Array.isArray(rule?.shortcuts) ? rule.shortcuts.filter((x) => x && x.url) : []
  }

  const renderTabIcon = (t: TabItem) => {
    if (loadingTabs.has(t.id)) return <Loader2 size={14} strokeWidth={2} className="spin" />
    if (t.favicon) {
      return <img src={t.favicon} alt="" draggable={false} onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} />
    }
    return <Globe size={14} strokeWidth={1.6} />
  }

  const renderTabRow = (t: TabItem, groupColor?: string) => {
    const isActive = t.id === activeTabId
    const isSplit = t.id === splitTabId
    const isFrozen = frozenTabs.has(t.id)
    // 已卸载（主进程拆了 webContents）：和「休眠」区分开——休眠的页面还在内存里，卸载的必须重新加载。
    const isUnloaded = recycledTabs.has(t.id)
    const isAgent = agentTabs.has(t.id)
    const isPlaceholder = dragVisual?.mode === 'tab' && dragVisual.id === t.id
    const isLoose = !groupColor
    const title = cleanTabTitle(t.title, stripTitleBadge) || t.url || '新标签页'

    return (
      <div
        key={t.id}
        data-tab-row-id={t.id}
        data-tab-flip-id={`tab:${t.id}`}
        data-group-flip-id={isLoose ? `loose:${t.id}` : undefined}
        className={`v-tab${isActive ? ' active' : ''}${isSplit ? ' split-secondary' : ''}${isFrozen ? ' asleep' : ''}${isUnloaded ? ' unloaded' : ''}${isAgent ? ' agent-active' : ''}${isPlaceholder ? ' drag-placeholder' : ''}`}
        style={{ '--tab-accent': groupColor || containerColor } as React.CSSProperties}
        title={title}
        onPointerDown={(e) => startPointerSort(e, 'tab', t.id, groupColor)}
        onClick={() => container && void window.fxk.activateTab(container.id, t.id)}
        onAuxClick={(e) => { if (e.button === 1 && container) onCloseTab(container.id, t.id) }}
        onContextMenu={(e) => void handleTabMenu(e, t)}
      >
        <span className="v-tab-fav">{renderTabIcon(t)}</span>
        {!rail && (
          <>
            <span className="v-tab-title">{title}</span>
            {isFrozen && !isUnloaded && (
              <span className="v-tab-sleep-ico" title="已休眠 · 仍在内存中，点击即唤醒">
                <Moon size={12} strokeWidth={1.7} />
              </span>
            )}
            {isUnloaded && (
              <span className="v-tab-unload-ico" title="已卸载 · 点击重新加载">
                <CloudDownload size={12} strokeWidth={1.7} />
              </span>
            )}
            <button
              className="v-tab-close"
              title="关闭"
              onClick={(e) => {
                e.stopPropagation()
                if (container) onCloseTab(container.id, t.id)
              }}
            >
              <X size={13} strokeWidth={1.8} />
            </button>
          </>
        )}
      </div>
    )
  }

  const renderDragGhost = () => {
    if (!dragVisual) return null

    if (dragVisual.mode === 'tab') {
      const t = tabs.find((x) => x.id === dragVisual.id)
      if (!t) return null
      const title = cleanTabTitle(t.title, stripTitleBadge) || t.url || '新标签页'
      const isActive = t.id === activeTabId
      const accent = dragVisual.groupColor || containerColor
      return createPortal(
        <div
          ref={ghostRef}
          className="drag-ghost-layer"
          style={{
            width: dragVisual.width,
            height: dragVisual.height,
            transform: `translate3d(${dragVisual.initLeft}px, ${dragVisual.initTop}px, 0)`,
            '--ghost-accent': accent,
          } as React.CSSProperties}
        >
          <div className={`drag-ghost-card v-tab-ghost${isActive ? ' active' : ''}${rail ? ' rail' : ''}`}>
            <span className="v-tab-fav">{renderTabIcon(t)}</span>
            {!rail && <span className="v-tab-title">{title}</span>}
          </div>
        </div>,
        document.body,
      )
    }

    if (dragVisual.mode === 'pinned') {
      const t = tabs.find((x) => x.id === dragVisual.id)
      if (!t) return null
      return createPortal(
        <div
          ref={ghostRef}
          className="drag-ghost-layer"
          style={{
            width: dragVisual.width,
            height: dragVisual.height,
            transform: `translate3d(${dragVisual.initLeft}px, ${dragVisual.initTop}px, 0)`,
            '--ghost-accent': containerColor,
          } as React.CSSProperties}
        >
          <div className="drag-ghost-card pinned-ghost">
            <span className="v-tab-fav">{renderTabIcon(t)}</span>
          </div>
        </div>,
        document.body,
      )
    }

    const g = groups.find((x) => x.id === dragVisual.id)
    if (!g) return null
    const gColor = g.color || '#3b82f6'
    const gInk = inkForBg(gColor)
    const count = normalTabs.filter((t) => t.groupId === g.id).length
    return createPortal(
      <div
        ref={ghostRef}
        className="drag-ghost-layer"
        style={{
          width: dragVisual.width,
          height: dragVisual.height,
          transform: `translate3d(${dragVisual.initLeft}px, ${dragVisual.initTop}px, 0)`,
          '--ghost-accent': gColor,
          '--gcolor': gColor,
          '--gink': gInk,
        } as React.CSSProperties}
      >
        {rail ? (
          <div className="drag-ghost-card group-rail-ghost">
            <span>{Array.from(g.name || '组')[0]}</span>
          </div>
        ) : (
          <div className="drag-ghost-card group-ghost">
            <span className="group-badge">
              <span className="group-caret">
                {g.collapsed ? <ChevronRight size={13} strokeWidth={2.4} /> : <ChevronDown size={13} strokeWidth={2.4} />}
              </span>
              <span className="group-badge-name">{g.name}</span>
            </span>
            <span className="group-count">{count}</span>
          </div>
        )}
      </div>,
      document.body,
    )
  }

  const frozenCount = frozenTabs.size
  const isTabDragging = dragVisual?.mode === 'tab'

  return (
    <>
      <aside
        className={`v-sidebar${rail ? ' rail' : ''}${dragVisual ? ' is-sorting' : ''}`}
        style={rail ? undefined : { width }}
        onContextMenu={(e) => void handleBlankMenu(e)}
      >
        <div className="sidebar-top-row">
          <button
            className="ico-btn sm"
            title={rail ? '展开侧栏' : '收起侧栏'}
            onClick={onToggleRail}
            style={rail ? { margin: '0 auto' } : { marginLeft: 'auto' }}
          >
            {rail ? <PanelLeftOpen size={15} strokeWidth={1.6} /> : <PanelLeftClose size={15} strokeWidth={1.6} />}
          </button>
        </div>

        {pinnedTabs.length > 0 && (
          <div className="pinned-grid" ref={pinnedGridRef}>
            {pinnedTabs.map((t) => {
              const isActive = t.id === activeTabId
              const isFrozen = frozenTabs.has(t.id)
              const isUnloaded = recycledTabs.has(t.id)
              const isPlaceholder = dragVisual?.mode === 'pinned' && dragVisual.id === t.id
              return (
                <button
                  key={t.id}
                  data-pinned-id={t.id}
                  data-pinned-flip-id={t.id}
                  className={`pinned-tile${isActive ? ' active' : ''}${isFrozen ? ' asleep' : ''}${isUnloaded ? ' unloaded' : ''}${isPlaceholder ? ' drag-placeholder' : ''}`}
                  title={`${cleanTabTitle(t.title, stripTitleBadge) || t.url || '固定标签页'}${isUnloaded ? ' · 已卸载，点击重新加载' : ''}`}
                  onPointerDown={(e) => startPointerSort(e, 'pinned', t.id)}
                  onClick={() => container && void window.fxk.activateTab(container.id, t.id)}
                  onAuxClick={(e) => {
                    if (e.button !== 1) return
                    e.preventDefault()
                    e.stopPropagation()
                    if (container) onCloseTab(container.id, t.id)
                  }}
                  onMouseDown={(e) => {
                    // 中键在 macOS 会触发自动滚动图标，固定页签上直接抹掉
                    if (e.button === 1) e.preventDefault()
                  }}
                  onContextMenu={(e) => void handleTabMenu(e, t)}
                >
                  <span className="v-tab-fav">{renderTabIcon(t)}</span>
                  {isUnloaded && <span className="pinned-unload-dot" />}
                </button>
              )
            })}
          </div>
        )}

        <div className="tab-scroll" ref={scrollRef}>
          {groups.map((g) => {
            const gTabs = normalTabs.filter((t) => t.groupId === g.id)
            const gColor = g.color || '#3b82f6'
            const gInk = inkForBg(gColor)
            const isGroupPlaceholder = dragVisual?.mode === 'group' && dragVisual.id === g.id
            const isCollapsedDropHover = isTabDragging && dragVisual?.hoverCollapsedGroupId === g.id
            const pulseStyle: React.CSSProperties | undefined =
              pulseGroupId === g.id
                ? {
                    outline: `2px solid ${gColor}`,
                    outlineOffset: '1px',
                    transform: 'scale(1.045)',
                    transition: 'transform .12s ease, outline-color .12s ease',
                  }
                : undefined
            return (
              <div
                key={g.id}
                data-group-id={g.id}
                data-group-flip-id={`group:${g.id}`}
                className={`tab-group${isGroupPlaceholder ? ' group-drag-placeholder' : ''}`}
                style={{ '--gcolor': gColor, '--gink': gInk } as React.CSSProperties}
              >
                {rail ? (
                  <button
                    data-group-head-id={g.id}
                    data-tab-flip-id={`ghead:${g.id}`}
                    className={`group-rail-head${g.collapsed ? ' collapsed' : ''}${isCollapsedDropHover ? ' drop-into-group' : ''}`}
                    title={`${g.name} (${gTabs.length})`}
                    style={pulseGroupId === g.id ? pulseStyle : undefined}
                    onPointerDown={(e) => startPointerSort(e, 'group', g.id, gColor)}
                    onClick={() => container && void window.fxk.toggleGroup(container.id, g.id)}
                    onContextMenu={(e) => void handleGroupMenu(e, g)}
                  >
                    <span>{Array.from(g.name || '组')[0]}</span>
                    {g.collapsed && <span style={{ fontSize: 9.5, opacity: 0.85 }}>{gTabs.length}</span>}
                  </button>
                ) : (
                  <div
                    data-group-head-id={g.id}
                    data-tab-flip-id={`ghead:${g.id}`}
                    className={`tab-group-head${isCollapsedDropHover ? ' drop-into-group' : ''}`}
                    style={pulseGroupId === g.id ? pulseStyle : undefined}
                    onPointerDown={(e) => {
                      if (renamingGroupId === g.id) return
                      startPointerSort(e, 'group', g.id, gColor)
                    }}
                    onClick={() => {
                      if (renamingGroupId === g.id) return
                      if (container) void window.fxk.toggleGroup(container.id, g.id)
                    }}
                    onContextMenu={(e) => void handleGroupMenu(e, g)}
                  >
                    {renamingGroupId === g.id ? (
                      <input
                        className="group-rename-input"
                        value={renameVal}
                        autoFocus
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setRenameVal(e.target.value)}
                        onBlur={() => void commitGroupRename(g)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void commitGroupRename(g)
                          else if (e.key === 'Escape') setRenamingGroupId(null)
                        }}
                      />
                    ) : (
                      <span className="group-badge">
                        <span className="group-caret">
                          {g.collapsed ? <ChevronRight size={13} strokeWidth={2.4} /> : <ChevronDown size={13} strokeWidth={2.4} />}
                        </span>
                        <span className="group-badge-name">{g.name}</span>
                      </span>
                    )}
                    {isCollapsedDropHover ? (
                      <span className="group-drop-hint">松手移入</span>
                    ) : (
                      <span className="group-count">{gTabs.length}</span>
                    )}
                    <div className="group-head-ops" onClick={(e) => e.stopPropagation()}>
                      {/* 2026-12-02 鱼仔：分组头固定一个按钮位 ——
                          有快捷网址的分组保留星标快捷入口；没有快捷网址的分组显示「+」，
                          点一下就在该分组里新建空白页签（起始页 limestart）。
                          新建页签与编辑分组的入口也仍在分组头右键菜单里。 */}
                      {(() => {
                        const groupShortcuts = shortcutsForGroup(g)
                        if (groupShortcuts.length > 0) {
                          return (
                            <button
                              className="ico-btn sm"
                              style={{ width: 22, height: 22 }}
                              title={`快捷入口 (${groupShortcuts.length})`}
                              onClick={(e) => onOpenGroupShortcuts(e.currentTarget, g, groupShortcuts)}
                            >
                              <Sparkles size={12} strokeWidth={1.7} />
                            </button>
                          )
                        }
                        return (
                          <button
                            className="ico-btn sm"
                            style={{ width: 22, height: 22 }}
                            title="新建空白页签"
                            onClick={() => container && void window.fxk.newTab(container.id, '', { groupId: g.id })}
                          >
                            <Plus size={13} strokeWidth={1.9} />
                          </button>
                        )
                      })()}
                    </div>
                  </div>
                )}
                {!g.collapsed && !isGroupPlaceholder && (
                  <div className={`tab-group-body${gTabs.length === 0 ? ' is-empty' : ''}`}>
                    {gTabs.map((t) => renderTabRow(t, gColor))}
                  </div>
                )}
              </div>
            )
          })}

          {looseTabs.map((t) => renderTabRow(t))}

          <div
            className="new-tab-row"
            data-tab-flip-id="new-tab-row"
            data-group-flip-id="new-tab-row"
          >
            <button
              className="new-tab-btn"
              title="新建标签页"
              onClick={() => container && void window.fxk.newTab(container.id, '')}
            >
              <Plus size={15} strokeWidth={1.75} />
              {!rail && (
                <>
                  <span>新建标签页</span>
                  <span className="kbd">{window.fxk.platform === 'darwin' ? '⌘T' : 'Ctrl+T'}</span>
                </>
              )}
            </button>
          </div>
        </div>

        {!rail && (
          <div className="sidebar-footer">
            <button
              className="sleep-pill"
              title="一键清理当前容器重复网址标签页"
              style={{ cursor: container ? 'pointer' : 'default', opacity: container ? 1 : 0.55 }}
              disabled={!container}
              onClick={() => {
                if (!container) return
                void window.fxk.dedupeTabs(container.id).then((r) => {
                  if (r && r.closed && r.closed > 0) {
                    void onRefresh()
                    onToast(`已清理 ${r.closed} 个重复标签页`)
                  } else {
                    onToast('当前容器没有重复标签页')
                  }
                })
              }}
            >
              <CopyX size={12} strokeWidth={1.7} />
              <span>去重</span>
            </button>
            {frozenCount > 0 && (
              <button
                className="sleep-pill"
                title="唤醒全部"
                onClick={onWakeAll}
              >
                <Moon size={12} strokeWidth={1.7} />
                <span>已休眠 {frozenCount} · 省 {sleepSavedMB} MB</span>
              </button>
            )}
          </div>
        )}
      </aside>

      {!rail && (
        <div
          className={`sidebar-resizer${resizing ? ' dragging' : ''}`}
          onMouseDown={startResize}
          onDoubleClick={() => onWidthChange(226)}
        />
      )}

      {renderDragGhost()}
    </>
  )
}
