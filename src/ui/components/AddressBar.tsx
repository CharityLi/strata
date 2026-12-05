import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  X,
  Lock,
  Loader2,
  ChevronDown,
  Star,
  Download,
  PanelLeft,
  MoreHorizontal,
  Columns2,
} from 'lucide-react'
import type {
  ContainerItem,
  DownloadItem,
  FavItem,
  FavSnapshot,
  TabItem,
} from '../types/fxk'
import { displayUrl } from '../constants/themes'
import { SearchEngineIcon } from './SearchEngineIcon'
import type { SearchEngineItem } from '../../shared/search-engines.js'
import type { PendingNavState } from '../store/useBrowserStore'

interface AddressBarProps {
  activeContainer: ContainerItem | null
  activeTab: TabItem | null
  activeEngine: SearchEngineItem
  navState: { canBack: boolean; canForward: boolean; loading: boolean }
  pendingNav: PendingNavState | null
  isTabLoading: boolean
  favorites: FavSnapshot
  downloads: DownloadItem[]
  sidebarVisible: boolean
  splitActive: boolean
  omniRef: React.MutableRefObject<HTMLInputElement | null>
  dlBtnRef: React.MutableRefObject<HTMLButtonElement | null>
  dlPulseKey: number
  onNavigate: (raw: string) => void
  onOmniMove: (delta: number) => void
  onOpenEnginePicker: (anchor: HTMLElement | null) => void
  onToggleSidebar: () => void
  onToggleSplit: () => void
  onOpenDownloads: (anchor: HTMLElement | null) => void
  onOpenMoreMenu: (anchor: HTMLElement | null) => void
  onOpenFavEdit: (fav: FavItem) => void
  onRefreshFavs: () => void
  onToast: (msg: string) => void
  onOpenOmniSuggest: (anchor: HTMLElement | null, query: string) => void
  onCloseOmniSuggest: () => void
}

export const AddressBar: React.FC<AddressBarProps> = ({
  activeContainer,
  activeTab,
  activeEngine,
  navState,
  pendingNav,
  isTabLoading,
  favorites,
  downloads,
  sidebarVisible,
  splitActive,
  omniRef,
  dlBtnRef,
  dlPulseKey,
  onNavigate,
  onOmniMove,
  onOpenEnginePicker,
  onToggleSidebar,
  onToggleSplit,
  onOpenDownloads,
  onOpenMoreMenu,
  onOpenFavEdit,
  onRefreshFavs,
  onToast,
  onOpenOmniSuggest,
  onCloseOmniSuggest,
}) => {
  const [inputVal, setInputVal] = useState('')
  const [focused, setFocused] = useState(false)
  const [loadPhase, setLoadPhase] = useState<null | 'loading' | 'slow'>(null)
  const omniWrapRef = useRef<HTMLDivElement | null>(null)
  const engineBtnRef = useRef<HTMLButtonElement | null>(null)
  const moreBtnRef = useRef<HTMLButtonElement | null>(null)
  const composingRef = useRef(false)
  const blurTimerRef = useRef<number | null>(null)

  const activePending = pendingNav && activeTab && pendingNav.tabId === activeTab.id ? pendingNav : null
  const curUrl = activeTab?.url || ''
  const shownUrl = activePending ? (activePending.url || activePending.displayText) : displayUrl(curUrl)
  const isHttps = /^https:\/\//i.test(activePending?.url || curUrl)
  const loading = navState.loading || isTabLoading || !!activePending
  const activeDownloadCount = downloads.filter((d) => d.state === 'progressing' && !d.paused).length

  const matchedFav = favorites.items.find((f) => f.url === curUrl) || null

  useEffect(() => {
    if (!focused) setInputVal(shownUrl)
  }, [shownUrl, focused])

  // 加载阶段提示：超过 2.5s 提示「加载中…」，超过 7s 提示「响应较慢…」，明确区分加载等待与白屏
  useEffect(() => {
    if (!loading) {
      setLoadPhase(null)
      return
    }
    const t1 = window.setTimeout(() => setLoadPhase('loading'), 2500)
    const t2 = window.setTimeout(() => setLoadPhase('slow'), 7000)
    return () => {
      window.clearTimeout(t1)
      window.clearTimeout(t2)
    }
  }, [loading, activeTab?.id, activePending?.startedAt])

  useEffect(() => () => {
    if (blurTimerRef.current) window.clearTimeout(blurTimerRef.current)
  }, [])

  const handleStarClick = async () => {
    if (!activeTab || !activeContainer) return
    if (matchedFav) {
      onOpenFavEdit(matchedFav)
      return
    }
    if (!curUrl || /^file:/i.test(curUrl)) {
      onToast('当前页面无法收藏')
      return
    }
    await window.fxk.fav.add({
      title: activeTab.title || curUrl,
      url: curUrl,
      favicon: activeTab.favicon,
      containerId: activeContainer.id,
    })
    onRefreshFavs()
    onToast('已收藏')
  }

  const zoomPct = activeTab?.zoom && Math.abs(activeTab.zoom - 1) > 0.01 ? Math.round(activeTab.zoom * 100) : null

  return (
    <div className="addrbar">
      <div className="nav-group">
        <button
          className="ico-btn"
          title="后退"
          disabled={!navState.canBack || !activeContainer || !activeTab}
          onClick={() => activeContainer && activeTab && void window.fxk.back(activeContainer.id, activeTab.id)}
        >
          <ArrowLeft size={16} strokeWidth={1.65} />
        </button>
        <button
          className="ico-btn"
          title="前进"
          disabled={!navState.canForward || !activeContainer || !activeTab}
          onClick={() => activeContainer && activeTab && void window.fxk.forward(activeContainer.id, activeTab.id)}
        >
          <ArrowRight size={16} strokeWidth={1.65} />
        </button>
        <button
          className="ico-btn"
          title={loading ? '停止' : '刷新'}
          disabled={!activeContainer || !activeTab}
          onClick={() => {
            if (!activeContainer || !activeTab) return
            if (loading) window.fxk.viewStop(activeTab.id)
            else void window.fxk.reload(activeContainer.id, activeTab.id)
          }}
        >
          {loading ? <X size={16} strokeWidth={1.7} /> : <RotateCw size={15} strokeWidth={1.65} />}
        </button>
      </div>

      <div className={`omnibox${loading ? ' loading' : ''}`} ref={omniWrapRef}>
        <button
          ref={engineBtnRef}
          type="button"
          className={`omni-engine-btn${loading ? ' loading' : ''}`}
          title={`搜索引擎：${activeEngine.label}（点击切换或自定义）`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onCloseOmniSuggest()
            onOpenEnginePicker(engineBtnRef.current)
          }}
        >
          {loading ? (
            <Loader2 size={14} strokeWidth={2} className="spin" />
          ) : (
            <SearchEngineIcon engine={activeEngine} size={16} />
          )}
          <ChevronDown size={11} strokeWidth={2} className="omni-engine-caret" />
        </button>

        {!loading && !focused && isHttps && (
          <span className="omni-lock" title="HTTPS 安全连接">
            <Lock size={12} strokeWidth={1.8} />
          </span>
        )}

        <input
          ref={omniRef}
          className="omni-input"
          value={inputVal}
          placeholder={`使用 ${activeEngine.label} 搜索或输入网址`}
          spellCheck={false}
          onFocus={(e) => {
            if (blurTimerRef.current) {
              window.clearTimeout(blurTimerRef.current)
              blurTimerRef.current = null
            }
            setFocused(true)
            e.currentTarget.select()
          }}
          onBlur={() => {
            setFocused(false)
            if (blurTimerRef.current) window.clearTimeout(blurTimerRef.current)
            blurTimerRef.current = window.setTimeout(() => {
              blurTimerRef.current = null
              onCloseOmniSuggest()
            }, 160)
          }}
          onCompositionStart={() => { composingRef.current = true }}
          onCompositionEnd={() => { composingRef.current = false }}
          onChange={(e) => {
            const v = e.target.value
            setInputVal(v)
            if (v.trim()) onOpenOmniSuggest(omniWrapRef.current, v.trim())
            else onCloseOmniSuggest()
          }}
          onKeyDown={(e) => {
            // 中文/日文/韩文输入法组合态按回车是确认候选词，绝不能提前触发网址跳转
            if (e.nativeEvent.isComposing || composingRef.current || e.keyCode === 229) return
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              onOmniMove(1)
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              onOmniMove(-1)
            } else if (e.key === 'Enter') {
              e.preventDefault()
              if (blurTimerRef.current) {
                window.clearTimeout(blurTimerRef.current)
                blurTimerRef.current = null
              }
              const raw = e.currentTarget.value
              onNavigate(raw)
              e.currentTarget.blur()
            } else if (e.key === 'Escape') {
              if (blurTimerRef.current) {
                window.clearTimeout(blurTimerRef.current)
                blurTimerRef.current = null
              }
              onCloseOmniSuggest()
              setInputVal(shownUrl)
              e.currentTarget.blur()
            }
          }}
        />

        <div className="omni-actions">
          {loading && loadPhase && !focused && (
            <span
              className={`omni-status-pill${loadPhase === 'slow' ? ' slow' : ''}`}
              title={loadPhase === 'slow' ? '站点响应较慢，仍在等待服务器返回（可点左侧停止或检查代理）' : '正在加载目标页面'}
            >
              {loadPhase === 'slow' ? '响应较慢…' : '加载中…'}
            </span>
          )}
          {zoomPct && (
            <button
              className="omni-pill-btn"
              title="重置缩放"
              onClick={() => activeTab && void window.fxk.zoom('reset', activeTab.id, 'ui')}
            >
              {zoomPct}%
            </button>
          )}
          <button
            className="ico-btn sm"
            title={matchedFav ? '编辑收藏' : '收藏'}
            onClick={() => void handleStarClick()}
          >
            <Star
              size={15}
              strokeWidth={1.65}
              className={`star-ico${matchedFav ? ' starred' : ''}`}
              fill={matchedFav ? 'currentColor' : 'none'}
            />
          </button>
        </div>
        {loading && <span className="omni-progress" aria-hidden="true" />}
      </div>

      <div className="addr-tools">
        <button
          className={`ico-btn${splitActive ? ' active' : ''}`}
          title="分屏"
          onClick={onToggleSplit}
        >
          <Columns2 size={16} strokeWidth={1.6} />
        </button>
        <button
          className={`ico-btn${sidebarVisible ? ' active' : ''}`}
          title="侧边栏"
          onClick={onToggleSidebar}
        >
          <PanelLeft size={16} strokeWidth={1.6} />
        </button>
        <button
          ref={dlBtnRef}
          className="ico-btn"
          title={activeDownloadCount > 0 ? `下载（${activeDownloadCount} 个进行中）` : '下载'}
          onClick={() => onOpenDownloads(dlBtnRef.current)}
        >
          <span key={dlPulseKey} className={dlPulseKey > 0 ? 'dl-ico-pulse' : undefined} style={{ display: 'inline-flex' }}>
            <Download size={16} strokeWidth={1.6} />
          </span>
          {activeDownloadCount > 0 && <span className="dl-badge">{activeDownloadCount > 9 ? '9+' : activeDownloadCount}</span>}
        </button>
        <button
          ref={moreBtnRef}
          className="ico-btn"
          title="菜单"
          onClick={() => onOpenMoreMenu(moreBtnRef.current)}
        >
          <MoreHorizontal size={16} strokeWidth={1.7} />
        </button>
      </div>
    </div>
  )
}
