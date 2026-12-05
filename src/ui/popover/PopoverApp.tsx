import React, { useEffect, useMemo, useState } from 'react'
import {
  FolderOpen,
  Search,
  Plus,
  Minus,
  Trash2,
  Copy,
  Pause,
  Play,
  X,
  File,
  Globe,
  Folder,
  ChevronUp,
  ChevronDown,
  Sun,
  Moon,
  Sparkles,
  Star,
  Clock,
  Download,
  Columns2,
  RotateCw,
  KeyRound,
  Code2,
  Settings,
  Layers,
  Check,
  Upload,
  FileDown,
  ZoomIn,
  Link2,
  Square,
  Flame,
  SlidersHorizontal,
} from 'lucide-react'
import type { DownloadItem, FavItem, FavSnapshot, GroupShortcut, PopoverPayload } from '../types/fxk'
import { applyThemeToDoc, formatBytes, looksLikeUrl, THEME_PRESETS } from '../constants/themes'
import {
  BUILTIN_SEARCH_ENGINES,
  engineColorFor,
  engineHostOf,
  engineShortFor,
  normalizeSearchTemplate,
  type SearchEngineItem,
} from '../../shared/search-engines.js'
import { REGION_PROFILES } from '../../shared/region-profiles.js'
import { FavIcon } from '../components/FavIcon'
import { SearchEngineIcon } from '../components/SearchEngineIcon'
import { DownloadFileIcon, isPreviewableFile } from './DownloadFileIcon'

function clampPos (anchor: PopoverPayload['anchorRect'], width: number, height: number, alignRight = true) {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const top = anchor ? Math.min(vh - height - 10, Math.max(8, anchor.y + anchor.height + 6)) : 82
  let left = anchor
    ? (alignRight ? anchor.x + anchor.width - width : anchor.x)
    : vw - width - 16
  left = Math.max(10, Math.min(vw - width - 10, left))
  return { left, top, width: Math.min(width, vw - 20), maxHeight: Math.min(height, vh - top - 12) }
}

export const PopoverApp: React.FC = () => {
  const [payload, setPayload] = useState<PopoverPayload | null>(null)

  useEffect(() => {
    const api = window.fxkPopover
    if (!api) return
    const offShow = api.onShow((p) => {
      if (p.theme) applyThemeToDoc(p.theme.mode, p.theme.accent)
      setPayload(p)
    })
    const offUpdate = api.onUpdate((patch) => {
      setPayload((prev) => {
        if (!prev) return prev
        if (patch.theme) applyThemeToDoc(patch.theme.mode, patch.theme.accent)
        return { ...prev, ...patch, data: { ...(prev.data || {}), ...(patch.data || {}) } }
      })
    })
    const offHide = api.onHide(() => setPayload(null))
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') api.close('escape')
    }
    window.addEventListener('keydown', onKey)
    return () => { offShow(); offUpdate(); offHide(); window.removeEventListener('keydown', onKey) }
  }, [])

  if (!payload) return null

  const close = (reason = 'outside') => window.fxkPopover?.close(reason)

  return (
    <div
      className="popover-stage"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close('outside')
      }}
    >
      {payload.kind === 'more-menu' && <MoreMenuCard payload={payload} />}
      {payload.kind === 'downloads' && <DownloadsCard payload={payload} />}
      {payload.kind === 'favorites' && <FavoritesCard payload={payload} />}
      {payload.kind === 'theme' && <ThemeCard payload={payload} />}
      {payload.kind === 'find' && <FindCard payload={payload} />}
      {payload.kind === 'omni' && <OmniCard payload={payload} />}
      {payload.kind === 'search-engine' && <SearchEngineCard payload={payload} />}
      {payload.kind === 'group-shortcuts' && <GroupShortcutsCard payload={payload} />}
      {payload.kind === 'cred-prompt' && <CredPromptCard payload={payload} />}
      {payload.kind === 'new-container' && <NewContainerCard payload={payload} />}
    </div>
  )
}

/* ==================== 0. 自绘 Edge 更多菜单 ==================== */
const MoreMenuCard: React.FC<{ payload: PopoverPayload }> = ({ payload }) => {
  const isMac = window.fxk.platform === 'darwin'
  const mod = isMac ? '⌘' : 'Ctrl+'
  const activeTabId = (payload.data?.activeTabId as string | null) || undefined
  const [zoomPct, setZoomPct] = useState<number>(Number(payload.data?.zoomPercent) || 100)
  const [mode, setMode] = useState<'light' | 'dark'>(payload.theme?.mode || 'light')
  const showFavBar = payload.data?.showFavBar !== false
  const splitActive = !!payload.data?.splitActive

  const pos = clampPos(payload.anchorRect, 248, 620, true)

  const runCmd = (cmd: string) => window.fxkPopover?.action('menu-cmd', { cmd })

  const doZoom = async (dir: 'in' | 'out' | 'reset') => {
    const r = await window.fxk.zoom(dir, activeTabId, 'menu')
    if (r?.percent) setZoomPct(r.percent)
  }

  const toggleMode = () => {
    const next = mode === 'dark' ? 'light' : 'dark'
    setMode(next)
    applyThemeToDoc(next, payload.theme?.accent || 'edge')
    window.fxkPopover?.action('set-theme', { mode: next })
  }

  return (
    <div className="popover-card" style={pos}>
      <div className="edge-menu-list">
        <button className="edge-menu-item" onClick={() => runCmd('new-tab')}>
          <span className="m-ico"><Plus size={15} strokeWidth={1.7} /></span>
          <span className="m-label">新建标签页</span>
          <span className="m-kbd">{mod}T</span>
        </button>
        <button className="edge-menu-item" onClick={() => runCmd('new-container')}>
          <span className="m-ico"><Layers size={15} strokeWidth={1.7} /></span>
          <span className="m-label">新建容器</span>
          <span className="m-kbd">{mod}N</span>
        </button>

        <div className="edge-menu-sep" />

        <div className="edge-zoom-row">
          <span className="m-ico"><ZoomIn size={14.5} strokeWidth={1.7} /></span>
          <span className="m-label">缩放</span>
          <div className="edge-zoom-controls">
            <button className="ico-btn sm" style={{ width: 22, height: 22 }} onClick={() => void doZoom('out')}>
              <Minus size={13} />
            </button>
            <span className="edge-zoom-val" onClick={() => void doZoom('reset')}>
              {zoomPct}%
            </span>
            <button className="ico-btn sm" style={{ width: 22, height: 22 }} onClick={() => void doZoom('in')}>
              <Plus size={13} />
            </button>
          </div>
        </div>

        <div className="edge-menu-sep" />

        <button className="edge-menu-item" onClick={() => runCmd('favorites')}>
          <span className="m-ico"><Star size={15} strokeWidth={1.7} /></span>
          <span className="m-label">收藏夹</span>
          <span className="m-kbd">⇧{mod}O</span>
        </button>
        <button className="edge-menu-item" onClick={() => runCmd('toggle-favbar')}>
          <span className="m-ico">{showFavBar ? <Check size={15} strokeWidth={1.9} /> : <span style={{ width: 15 }} />}</span>
          <span className="m-label">收藏栏</span>
        </button>
        <button className="edge-menu-item" onClick={() => runCmd('history')}>
          <span className="m-ico"><Clock size={15} strokeWidth={1.7} /></span>
          <span className="m-label">历史记录</span>
          <span className="m-kbd">{mod}Y</span>
        </button>
        <button className="edge-menu-item" onClick={() => runCmd('downloads')}>
          <span className="m-ico"><Download size={15} strokeWidth={1.7} /></span>
          <span className="m-label">下载</span>
          <span className="m-kbd">{mod}J</span>
        </button>

        <div className="edge-menu-sep" />

        <button className="edge-menu-item" onClick={() => runCmd('find')}>
          <span className="m-ico"><Search size={15} strokeWidth={1.7} /></span>
          <span className="m-label">页内查找</span>
          <span className="m-kbd">{mod}F</span>
        </button>
        <button className="edge-menu-item" onClick={() => runCmd('split')}>
          <span className="m-ico"><Columns2 size={15} strokeWidth={1.7} /></span>
          <span className="m-label">{splitActive ? '退出分屏' : '分屏'}</span>
          <span className="m-kbd">⇧{mod}E</span>
        </button>
        <button className="edge-menu-item" onClick={() => runCmd('reload-all')}>
          <span className="m-ico"><RotateCw size={14.5} strokeWidth={1.7} /></span>
          <span className="m-label">刷新全部</span>
        </button>
        <button className="edge-menu-item" onClick={() => runCmd('sleep-all')}>
          <span className="m-ico"><Moon size={14.5} strokeWidth={1.7} /></span>
          <span className="m-label">休眠后台</span>
        </button>

        <div className="edge-menu-sep" />

        <button className="edge-menu-item" onClick={() => runCmd('credentials')}>
          <span className="m-ico"><KeyRound size={15} strokeWidth={1.7} /></span>
          <span className="m-label">密码管理</span>
        </button>
        <button className="edge-menu-item" onClick={() => runCmd('devtools')}>
          <span className="m-ico"><Code2 size={15} strokeWidth={1.7} /></span>
          <span className="m-label">开发者工具</span>
        </button>
        <button className="edge-menu-item" onClick={toggleMode}>
          <span className="m-ico">{mode === 'dark' ? <Sun size={15} strokeWidth={1.7} /> : <Moon size={15} strokeWidth={1.7} />}</span>
          <span className="m-label">{mode === 'dark' ? '浅色外观' : '深色外观'}</span>
        </button>

        <div className="edge-menu-sep" />

        <button className="edge-menu-item" onClick={() => runCmd('settings')}>
          <span className="m-ico"><Settings size={15} strokeWidth={1.7} /></span>
          <span className="m-label">设置</span>
          <span className="m-kbd">{mod},</span>
        </button>
      </div>
    </div>
  )
}

/* ==================== 1. 下载浮层 ==================== */
const DownloadsCard: React.FC<{ payload: PopoverPayload }> = ({ payload }) => {
  const [items, setItems] = useState<DownloadItem[]>([])
  const [dlDir, setDlDir] = useState('')
  const [query, setQuery] = useState('')
  const [showSearch, setShowSearch] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [newUrl, setNewUrl] = useState('')

  const parsePayload = (d: unknown): { items: DownloadItem[]; dir?: string } => {
    if (Array.isArray(d)) return { items: d as DownloadItem[] }
    if (d && typeof d === 'object') {
      const obj = d as { items?: unknown; dir?: unknown }
      return {
        items: Array.isArray(obj.items) ? (obj.items as DownloadItem[]) : [],
        dir: typeof obj.dir === 'string' ? obj.dir : undefined,
      }
    }
    return { items: [] }
  }

  const reload = async () => {
    try {
      const raw = await window.fxk.downloads()
      const parsed = parsePayload(raw)
      setItems(parsed.items)
      if (parsed.dir) setDlDir(parsed.dir)
    } catch {}
  }

  useEffect(() => {
    void reload()
    return window.fxk.onDownloads((raw) => {
      const parsed = parsePayload(raw)
      setItems(parsed.items)
      if (parsed.dir) setDlDir(parsed.dir)
    })
  }, [])

  const toast = (text: string) => window.fxkPopover?.action('toast', { text })

  const submitNewDownload = async () => {
    const raw = newUrl.trim()
    if (!raw) return
    const r = await window.fxk.dlAdd({
      url: raw,
      containerId: payload.data?.containerId as string | undefined,
    })
    if (r?.ok) {
      setNewUrl('')
      setShowAdd(false)
      toast('已加入下载队列')
      await reload()
    } else {
      toast(`添加失败：${r?.error || '请检查下载链接'}`)
    }
  }

  const handleOpenFile = async (d: DownloadItem) => {
    if (d.exists === false) {
      toast('文件已被移动或删除')
      return
    }
    const r = await window.fxk.openDownloadFile(d.id)
    if (r && typeof r === 'object' && r.ok === false) {
      toast(`打不开：${r.error || '文件不存在'}`)
      await reload()
    }
  }

  const handlePreviewFile = async (d: DownloadItem) => {
    if (d.exists === false) {
      toast('文件已被移动或删除')
      return
    }
    const r = await window.fxk.previewDownload?.(d.id)
    if (r && r.ok === false) {
      toast(`无法预览：${r.error || '文件不存在'}`)
      await reload()
    }
  }

  const handleShowInFinder = async (d: DownloadItem) => {
    const r = await window.fxk.openDownload(d.id)
    if (r === false || (r && typeof r === 'object' && r.ok === false)) {
      toast((r && typeof r === 'object' && r.error) || '文件已被移动或删除')
      await reload()
    }
  }

  const handleCopyFile = async (d: DownloadItem) => {
    try {
      const r = await window.fxk.copyDownloadFile(d.id)
      if (r?.ok) {
        toast('已复制文件，可粘贴到访达')
        return
      }
      if (r?.reason === 'missing') {
        toast('文件已不在磁盘上')
        await reload()
      } else if (r?.reason === 'unreadable') {
        toast('文件不可读，无法复制')
      } else if (r?.reason === 'osascript') {
        toast('复制失败：系统剪贴板写入失败，请重试')
      } else {
        toast('复制失败，请重试')
      }
    } catch {
      toast('复制失败，请重试')
    }
  }

  const handleCopyUrl = async (d: DownloadItem) => {
    const ok = await window.fxk.copyDownloadUrl(d.id)
    toast(ok ? '已复制下载链接' : '该记录没有可复制的链接')
  }

  const handleRetry = async (d: DownloadItem) => {
    if (!d.url) {
      toast('该记录没有可用的下载链接')
      return
    }
    if (d.engine && d.engine !== 'electron') {
      const r = await window.fxk.dlAdd({
        url: d.url,
        filename: d.filename,
        engine: d.engine,
        containerId: payload.data?.containerId as string | undefined,
      })
      if (r?.ok) {
        toast('已重新加入下载队列')
        await reload()
      } else {
        toast(`重试失败：${r?.error || '未知原因'}`)
      }
      return
    }
    window.fxkPopover?.action('open-tab', { url: d.url })
    toast('已重新发起下载')
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter((d) => `${d.filename} ${d.host || ''} ${d.url}`.toLowerCase().includes(q))
  }, [items, query])

  const pos = clampPos(payload.anchorRect, 540, 480, true)

  return (
    <div className="popover-card" style={pos}>
      <div className="popover-head">
        <h4>下载</h4>
        <div style={{ display: 'flex', gap: 2 }}>
          <button
            className={`ico-btn sm${showAdd ? ' active' : ''}`}
            title="新建下载（支持直链 / 视频链接）"
            onClick={() => { setShowAdd((v) => !v); setShowSearch(false) }}
          >
            <Plus size={15} />
          </button>
          <button
            className="ico-btn sm"
            title={dlDir ? `打开下载目录\n${dlDir}` : '打开下载目录'}
            onClick={() => void window.fxk.openDownloadsDir()}
          >
            <FolderOpen size={15} />
          </button>
          <button
            className={`ico-btn sm${showSearch ? ' active' : ''}`}
            title="搜索下载记录"
            onClick={() => { setShowSearch((v) => !v); setShowAdd(false) }}
          >
            <Search size={15} />
          </button>
          <button
            className="ico-btn sm"
            title="清除已结束的记录"
            onClick={async () => {
              await window.fxk.clearDownloads('finished')
              await reload()
              toast('已清除已结束的下载记录')
            }}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      {showSearch && (
        <div style={{ padding: '8px 10px 4px' }}>
          <input
            className="field-input"
            placeholder="搜索文件名、站点或链接"
            value={query}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                setQuery('')
                setShowSearch(false)
              }
            }}
          />
        </div>
      )}

      {showAdd && (
        <div style={{ padding: '8px 10px 4px', display: 'flex', gap: 6 }}>
          <input
            className="field-input"
            placeholder="粘贴 http / https 下载链接"
            value={newUrl}
            autoFocus
            onChange={(e) => setNewUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void submitNewDownload()
              } else if (e.key === 'Escape') {
                e.stopPropagation()
                setShowAdd(false)
              }
            }}
          />
          <button className="btn primary sm" onClick={() => void submitNewDownload()}>
            下载
          </button>
        </div>
      )}

      <div className="popover-list">
        {filtered.length === 0 ? (
          <div className="pop-empty">{query.trim() ? '没有匹配的下载记录' : '暂无下载'}</div>
        ) : (
          filtered.map((d) => {
            const received = d.received ?? d.receivedBytes ?? 0
            const total = d.total ?? d.totalBytes ?? 0
            const hasTotal = total > 0
            const pct = hasTotal ? Math.min(100, Math.round((received / total) * 100)) : 0
            const isNative = !d.engine || d.engine === 'electron'
            const isStalled = d.state === 'progressing' && !d.paused && (d.stalledMs || 0) > 0
            const canOpenFile = d.state === 'completed' && d.exists !== false
            const canPreview = canOpenFile && isPreviewableFile(d.filename)
            const canRetry =
              d.state === 'cancelled' ||
              d.state === 'interrupted' ||
              (d.state === 'completed' && d.exists === false)

            let subText = ''
            if (d.state === 'progressing') {
              if (d.paused) {
                subText = `已暂停 · ${formatBytes(received)}${hasTotal ? ` / ${formatBytes(total)}` : ''}`
              } else {
                const speedStr = d.speed && d.speed > 0 ? ` · ${formatBytes(d.speed)}/s` : ''
                const stallStr = isStalled ? ` · 已停滞 ${Math.max(1, Math.floor((d.stalledMs || 0) / 1000))} 秒` : ''
                subText = hasTotal
                  ? `${formatBytes(received)} / ${formatBytes(total)} · ${pct}%${speedStr}${stallStr}`
                  : `${formatBytes(received)} · 未知大小${speedStr}${stallStr}`
              }
            } else if (d.state === 'completed') {
              subText = d.exists === false ? '文件已删除' : `打开文件 · ${formatBytes(total || received)}`
            } else if (d.state === 'cancelled') {
              subText = '已取消'
            } else if (d.state === 'interrupted') {
              subText = d.note ? `已中断 · ${d.note}` : '已中断'
            } else if (d.state === 'blocked') {
              subText = d.note ? `已拦截 · ${d.note}` : '已拦截'
            }

            return (
              <div
                key={d.id}
                className={`pop-row${canOpenFile ? ' dl-row-openable' : ''}`}
                style={{ alignItems: 'flex-start' }}
                onClick={() => canOpenFile && void handleOpenFile(d)}
              >
                <DownloadFileIcon
                  item={d}
                  isStalled={isStalled}
                  onPreview={canPreview ? () => void handlePreviewFile(d) : undefined}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    title={d.savePath ? `${d.filename}\n${d.savePath}` : d.filename}
                    style={{
                      fontSize: 12.5,
                      fontWeight: 500,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      textDecoration: d.state === 'completed' && d.exists === false ? 'line-through' : undefined,
                      color: d.state === 'completed' && d.exists === false ? 'var(--text-tertiary)' : undefined,
                    }}
                  >
                    {d.filename || '未命名下载'}
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      color: isStalled ? 'var(--danger)' : canOpenFile ? 'var(--accent)' : 'var(--text-secondary)',
                      marginTop: 2,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {subText}
                  </div>
                  {d.state === 'progressing' && (
                    <div className="dl-progress-track">
                      {hasTotal ? (
                        <div className="dl-progress-fill" style={{ width: `${Math.max(2, pct)}%` }} />
                      ) : (
                        <div className="dl-progress-indet" />
                      )}
                    </div>
                  )}
                </div>
                <div
                  style={{ display: 'flex', gap: 2, flex: 'none' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  {d.state === 'progressing' && isNative && (
                    <button
                      className="ico-btn sm"
                      title={d.paused ? '继续下载' : '暂停下载'}
                      onClick={async () => {
                        const r = d.paused
                          ? await window.fxk.resumeDownload(d.id)
                          : await window.fxk.pauseDownload(d.id)
                        if (r?.ok === false && r.error) toast(r.error)
                        await reload()
                      }}
                    >
                      {d.paused ? <Play size={13} /> : <Pause size={13} />}
                    </button>
                  )}
                  {d.state === 'progressing' && (
                    <button
                      className="ico-btn sm"
                      title="取消下载"
                      onClick={async () => {
                        const r = await window.fxk.cancelDownload(d.id)
                        if (r?.ok === false && r.error) toast(r.error)
                        await reload()
                      }}
                    >
                      <Square size={12} />
                    </button>
                  )}
                  {canOpenFile && (
                    <>
                      <button
                        className="ico-btn sm"
                        title="复制文件（可粘贴到访达/微信）"
                        onClick={() => void handleCopyFile(d)}
                      >
                        <Copy size={13} />
                      </button>
                      <button
                        className="ico-btn sm"
                        title="在访达中显示"
                        onClick={() => void handleShowInFinder(d)}
                      >
                        <FolderOpen size={13} />
                      </button>
                    </>
                  )}
                  {canRetry && (
                    <button
                      className="ico-btn sm"
                      title="重新下载"
                      onClick={() => void handleRetry(d)}
                    >
                      <RotateCw size={13} />
                    </button>
                  )}
                  {d.url && d.state !== 'blocked' && (
                    <button
                      className="ico-btn sm"
                      title="复制下载链接"
                      onClick={() => void handleCopyUrl(d)}
                    >
                      <Link2 size={13} />
                    </button>
                  )}
                  <button
                    className="ico-btn sm"
                    title="从列表移除"
                    onClick={async () => {
                      await window.fxk.removeDownload(d.id)
                      await reload()
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

/* ==================== 2. 收藏夹浮层 ==================== */
const FavoritesCard: React.FC<{ payload: PopoverPayload }> = ({ payload }) => {
  const [snap, setSnap] = useState<FavSnapshot>({ folders: [], items: [] })
  const [query, setQuery] = useState('')
  const [folderId, setFolderId] = useState<string | null>(null)
  const [addingFolder, setAddingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const containerId = (payload.data?.containerId as string | null) || undefined
  const hostIcons = (payload.data?.hostIcons as Record<string, string> | undefined) || undefined

  const load = async () => {
    try {
      const f = await window.fxk.fav.list(containerId)
      if (f) setSnap(f)
    } catch {}
  }

  useEffect(() => {
    void load()
    return window.fxk.fav.onList((f) => setSnap(f))
  }, [])

  const createFolder = async () => {
    const name = newFolderName.trim()
    if (!name) return
    await window.fxk.fav.addFolder(name, folderId || 'bar', containerId)
    setNewFolderName('')
    setAddingFolder(false)
    await load()
  }

  const pos = clampPos(payload.anchorRect, 356, 460, true)
  const q = query.trim().toLowerCase()
  const matchRoot = (v?: string | null) => !v || v === 'bar' || v === 'other'
  const folders = q ? [] : (snap.folders || []).filter((f) => (folderId ? f.parentId === folderId : matchRoot(f.parentId)))
  const items = (snap.items || []).filter((it) => {
    if (q) return `${it.title} ${it.url}`.toLowerCase().includes(q)
    return folderId ? it.folderId === folderId : matchRoot(it.folderId)
  })

  return (
    <div className="popover-card" style={pos}>
      <div className="popover-head">
        <h4>{folderId ? (snap.folders.find((f) => f.id === folderId)?.name || '收藏夹') : '收藏夹'}</h4>
        <div style={{ display: 'flex', gap: 2 }}>
          {folderId && (
            <button className="btn sm" onClick={() => setFolderId(null)}>返回</button>
          )}
          <button
            className="ico-btn sm"
            title="新建文件夹"
            onClick={() => setAddingFolder((v) => !v)}
          >
            <Plus size={15} />
          </button>
          <button
            className="ico-btn sm"
            title="导入 HTML"
            onClick={async () => {
              const r = await window.fxk.fav.importHtml(containerId)
              if (r?.ok) {
                await load()
                window.fxkPopover?.action('toast', { text: `已导入 ${r.count || 0} 条` })
              }
            }}
          >
            <Upload size={14} />
          </button>
          <button
            className="ico-btn sm"
            title="导出 HTML"
            onClick={async () => {
              const r = await window.fxk.fav.exportHtml(containerId)
              if (r?.ok) window.fxkPopover?.action('toast', { text: '已导出收藏夹' })
            }}
          >
            <FileDown size={14} />
          </button>
        </div>
      </div>

      {addingFolder && (
        <div style={{ padding: '8px 10px 0', display: 'flex', gap: 6 }}>
          <input
            className="field-input"
            placeholder="文件夹名称"
            value={newFolderName}
            autoFocus
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void createFolder()
              else if (e.key === 'Escape') setAddingFolder(false)
            }}
          />
          <button className="btn primary sm" onClick={() => void createFolder()}>创建</button>
        </div>
      )}

      <div style={{ padding: '8px 10px 4px' }}>
        <input
          className="field-input"
          placeholder="搜索"
          value={query}
          autoFocus={!addingFolder}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className="popover-list">
        {folders.map((f) => (
          <div key={f.id} className="pop-row" onClick={() => setFolderId(f.id)}>
            <Folder size={15} style={{ color: 'var(--accent)', flex: 'none' }} />
            <span style={{ flex: 1, fontSize: 12.5 }}>{f.name}</span>
          </div>
        ))}
        {items.map((it: FavItem) => (
          <div
            key={it.id}
            className="pop-row"
            onClick={() => window.fxkPopover?.action('open-tab', { url: it.url })}
          >
            <FavIcon url={it.url} favicon={it.favicon} hostIcons={hostIcons} size={15} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {it.title || it.url}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {it.url}
              </div>
            </div>
            <button
              className="ico-btn sm"
              title="删除"
              onClick={async (e) => {
                e.stopPropagation()
                await window.fxk.fav.remove(it.id)
                await load()
              }}
            >
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        {folders.length === 0 && items.length === 0 && (
          <div className="pop-empty">暂无收藏</div>
        )}
      </div>
    </div>
  )
}

/* ==================== 3. 主题浮层 ==================== */
const ThemeCard: React.FC<{ payload: PopoverPayload }> = ({ payload }) => {
  const [mode, setMode] = useState<'light' | 'dark'>(payload.theme?.mode || 'light')
  const [accent, setAccent] = useState(payload.theme?.accent || 'edge')
  const pos = clampPos(payload.anchorRect, 256, 220, true)

  const pickMode = (m: 'light' | 'dark') => {
    setMode(m)
    applyThemeToDoc(m, accent)
    window.fxkPopover?.action('set-theme', { mode: m })
  }
  const pickAccent = (a: string) => {
    setAccent(a)
    applyThemeToDoc(mode, a)
    window.fxkPopover?.action('set-theme', { accent: a })
  }

  return (
    <div className="popover-card" style={pos}>
      <div className="popover-head">
        <h4>主题</h4>
      </div>
      <div style={{ display: 'flex', gap: 6, padding: '10px 14px 4px' }}>
        <button className={`btn sm${mode === 'light' ? ' primary' : ''}`} style={{ flex: 1 }} onClick={() => pickMode('light')}>
          <Sun size={13} /> 浅色
        </button>
        <button className={`btn sm${mode === 'dark' ? ' primary' : ''}`} style={{ flex: 1 }} onClick={() => pickMode('dark')}>
          <Moon size={13} /> 深色
        </button>
      </div>
      <div className="theme-swatches">
        {THEME_PRESETS.map((p) => (
          <button
            key={p.id}
            className={`swatch-btn${accent === p.id ? ' active' : ''}`}
            style={{ background: p.swatch }}
            title={p.name}
            onClick={() => pickAccent(p.id)}
          />
        ))}
      </div>
    </div>
  )
}

/* ==================== 4. 页内查找浮层 (兼容 Ace / Monaco 编辑器全文检索) ==================== */
const FindCard: React.FC<{ payload: PopoverPayload }> = ({ payload }) => {
  const [text, setText] = useState('')
  const [matchText, setMatchText] = useState('')
  const [editorHits, setEditorHits] = useState<Array<{ line: number; col: number; text: string; len: number }>>([])
  const wcId = Number(payload.data?.activeWcId || 0)
  const tabId = (payload.data?.activeTabId as string | null) || undefined

  useEffect(() => {
    return window.fxk.onFindResult((p) => {
      if (!p) return
      const res = p.result || p
      setMatchText(`${res.activeMatchOrdinal || 0}/${res.matches || 0}`)
    })
  }, [])

  const runFind = async (q: string, opts?: { forward?: boolean; findNext?: boolean }) => {
    if (!q) {
      void window.fxk.findStop(wcId, 'clearSelection', tabId)
      setMatchText('')
      setEditorHits([])
      return
    }
    const ed = await window.fxk.findEditor(wcId, q, { forward: opts?.forward !== false, findNext: !!opts?.findNext }, tabId).catch(() => null)
    if (ed && ed.ok && ed.kind) {
      setMatchText(`${ed.index || 0}/${ed.matches || 0}`)
      if (!opts?.findNext) {
        const list = await window.fxk.findEditorList(wcId, q, 60, tabId).catch(() => null)
        setEditorHits(list?.hits || [])
      }
      return
    }
    setEditorHits([])
    void window.fxk.findRun(wcId, q, { forward: opts?.forward !== false, findNext: !!opts?.findNext }, tabId)
  }

  const closeFind = () => {
    void window.fxk.findStop(wcId, 'clearSelection', tabId)
    window.fxkPopover?.action('find-close', {})
  }

  const pos = { right: 18, top: 82, width: 376 }

  return (
    <div className="popover-card" style={pos}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 10px' }}>
        <input
          className="field-input"
          placeholder="查找"
          value={text}
          autoFocus
          onChange={(e) => { setText(e.target.value); void runFind(e.target.value, { forward: true, findNext: false }) }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); void runFind(text, { forward: !e.shiftKey, findNext: true }) }
            else if (e.key === 'Escape') { e.preventDefault(); closeFind() }
          }}
        />
        <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', minWidth: 38, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>{matchText}</span>
        <button className="ico-btn sm" onClick={() => void runFind(text, { forward: false, findNext: true })}><ChevronUp size={15} /></button>
        <button className="ico-btn sm" onClick={() => void runFind(text, { forward: true, findNext: true })}><ChevronDown size={15} /></button>
        <button className="ico-btn sm" onClick={closeFind}><X size={15} /></button>
      </div>
      {editorHits.length > 0 && (
        <div className="find-hits-list">
          {editorHits.map((h, i) => (
            <div
              key={`${h.line}-${h.col}-${i}`}
              className="find-hit-row"
              onClick={() => void window.fxk.findEditorGoto(wcId, h.line, h.col, h.len, tabId)}
            >
              <span className="find-hit-ln">{h.line}</span>
              <span className="find-hit-tx">{h.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/* ==================== 5. 地址栏补全浮层 ==================== */
const OmniCard: React.FC<{ payload: PopoverPayload }> = ({ payload }) => {
  const query = String(payload.data?.query || '')
  const items = (payload.data?.suggestions as Array<{ title: string; url: string; kind: string }>) || []
  const activeIndex = Number(payload.data?.activeIndex || 0)
  const engineLabel = String(payload.data?.engineLabel || 'Bing')
  const isUrl = looksLikeUrl(query)
  const anchor = payload.anchorRect
  // rect 模式下本视图的原点就是地址栏下方（主进程已 setBounds），
  // 若再叠一次 anchor 坐标会双重偏移到页面中下方并被裁切 —— 直接用相对边距贴合。
  const rectMode = payload.mode === 'rect'
  const style: React.CSSProperties = rectMode
    ? { left: 8, top: 2, right: 8, width: 'auto', maxHeight: 'calc(100% - 14px)' }
    : anchor
      ? { left: anchor.x, top: anchor.y + anchor.height + 4, width: anchor.width, maxHeight: 340 }
      : { left: 260, top: 82, width: 520, maxHeight: 340 }

  // 用 onMouseDown 触发跳转：点击浮层视图时会先触发主壳地址栏 onBlur，
  // 若用 onClick，按键稍慢就会被 160ms blur 关闭竞态吃掉导致「点了没跳转」。
  const pick = (e: React.MouseEvent, url: string) => {
    if (e.button !== 0) return
    e.preventDefault()
    window.fxkPopover?.action('navigate', { url })
  }

  return (
    <div className="popover-card" style={style}>
      <div className="popover-list">
        <div
          className={`pop-row${activeIndex === 0 ? ' active' : ''}`}
          onMouseDown={(e) => pick(e, query)}
        >
          {isUrl
            ? <Globe size={14} style={{ color: 'var(--accent)', flex: 'none' }} />
            : <Search size={14} style={{ color: 'var(--accent)', flex: 'none' }} />}
          <span style={{ flex: 1, fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {query}
          </span>
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)', flex: 'none' }}>
            {isUrl ? '访问网址' : `用 ${engineLabel} 搜索`}
          </span>
        </div>
        {items.map((it, idx) => (
          <div
            key={idx}
            className={`pop-row${activeIndex === idx + 1 ? ' active' : ''}`}
            onMouseDown={(e) => pick(e, it.url)}
          >
            {it.kind === 'fav'
              ? <Star size={14} style={{ color: 'var(--star)', flex: 'none' }} />
              : <Globe size={14} style={{ color: 'var(--text-tertiary)', flex: 'none' }} />}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.title}</div>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.url}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/* ==================== 5.5 地址栏搜索引擎快速切换与自定义浮层 ==================== */
const SearchEngineCard: React.FC<{ payload: PopoverPayload }> = ({ payload }) => {
  const initEngines = (payload.data?.engines as SearchEngineItem[] | undefined) || BUILTIN_SEARCH_ENGINES
  const [engines, setEngines] = useState<SearchEngineItem[]>(initEngines)
  const [activeId, setActiveId] = useState<string>(String(payload.data?.activeId || 'bing'))
  const [adding, setAdding] = useState(false)
  const [label, setLabel] = useState('')
  const [tpl, setTpl] = useState('')
  const [err, setErr] = useState('')

  useEffect(() => {
    if (Array.isArray(payload.data?.engines)) setEngines(payload.data.engines as SearchEngineItem[])
    if (typeof payload.data?.activeId === 'string') setActiveId(payload.data.activeId)
  }, [payload.data?.engines, payload.data?.activeId])

  const pos = clampPos(payload.anchorRect, 316, 470, false)

  const selectEngine = (e: SearchEngineItem) => {
    setActiveId(e.id)
    window.fxkPopover?.action('set-search-engine', { engineId: e.id, label: e.label })
  }

  const handleAdd = () => {
    const cleanLabel = label.trim()
    const cleanTpl = normalizeSearchTemplate(tpl)
    if (!cleanLabel) { setErr('请填写引擎名称'); return }
    if (!cleanTpl) { setErr('请填写有效的 http/https 搜索地址模板'); return }
    const nextItem: SearchEngineItem = {
      id: `custom_${Date.now().toString(36)}`,
      label: cleanLabel.slice(0, 32),
      short: engineShortFor(cleanLabel),
      color: engineColorFor(cleanLabel),
      urlTemplate: cleanTpl,
      builtin: false,
      custom: true,
    }
    const nextCustom = [...engines.filter((x) => x.custom), nextItem]
    const nextAll = [...BUILTIN_SEARCH_ENGINES, ...nextCustom]
    setEngines(nextAll)
    setActiveId(nextItem.id)
    setLabel('')
    setTpl('')
    setErr('')
    setAdding(false)
    window.fxkPopover?.action('save-custom-engines', {
      customSearchEngines: nextCustom,
      searchEngine: nextItem.id,
      close: true,
      toast: `已添加并切换到「${nextItem.label}」`,
    })
  }

  const handleDelete = (e: React.MouseEvent, target: SearchEngineItem) => {
    e.stopPropagation()
    const nextCustom = engines.filter((x) => x.custom && x.id !== target.id)
    const nextAll = [...BUILTIN_SEARCH_ENGINES, ...nextCustom]
    const nextActive = activeId === target.id ? 'bing' : activeId
    setEngines(nextAll)
    setActiveId(nextActive)
    window.fxkPopover?.action('save-custom-engines', {
      customSearchEngines: nextCustom,
      searchEngine: nextActive,
      close: false,
      toast: `已删除「${target.label}」`,
    })
  }

  return (
    <div className="popover-card" style={pos}>
      <div className="popover-head">
        <h4>切换搜索引擎</h4>
        <button
          className={`btn sm${adding ? ' primary' : ''}`}
          onClick={() => { setAdding((v) => !v); setErr('') }}
        >
          <Plus size={13} />
          <span>自定义</span>
        </button>
      </div>

      {adding && (
        <div
          style={{
            padding: '10px 12px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--shell-bg-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <input
            className="field-input"
            placeholder="名称，如：掘金 / MDN / 站内搜"
            value={label}
            autoFocus
            onChange={(e) => { setLabel(e.target.value); setErr('') }}
          />
          <input
            className="field-input"
            placeholder="搜索网址，用 {q} 表示关键词，如 https://.../search?q={q}"
            value={tpl}
            onChange={(e) => { setTpl(e.target.value); setErr('') }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAdd() } }}
          />
          {err && <div style={{ fontSize: 11, color: 'var(--danger)' }}>{err}</div>}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>兼容 {'{q}'} 或 %s 占位符</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="btn sm" onClick={() => { setAdding(false); setErr('') }}>取消</button>
              <button className="btn sm primary" onClick={handleAdd}>添加并使用</button>
            </div>
          </div>
        </div>
      )}

      <div className="popover-list" style={{ maxHeight: 320 }}>
        {engines.map((eng) => {
          const isCur = eng.id === activeId
          return (
            <div
              key={eng.id}
              className={`pop-row${isCur ? ' active' : ''}`}
              onClick={() => selectEngine(eng)}
            >
              <SearchEngineIcon engine={eng} size={20} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: isCur ? 600 : 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {eng.label}
                  {eng.id === 'bing' && <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)', marginLeft: 5 }}>默认</span>}
                  {eng.custom && <span style={{ fontSize: 10.5, color: 'var(--accent)', marginLeft: 5 }}>自定义</span>}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {engineHostOf(eng.urlTemplate) || eng.urlTemplate}
                </div>
              </div>
              {eng.custom && (
                <button
                  className="ico-btn sm"
                  title="删除自定义引擎"
                  onClick={(ev) => handleDelete(ev, eng)}
                >
                  <Trash2 size={13} />
                </button>
              )}
              {isCur && <Check size={14} strokeWidth={2.2} style={{ color: 'var(--accent)', flex: 'none' }} />}
            </div>
          )
        })}
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '7px 12px',
          borderTop: '1px solid var(--border)',
          background: 'var(--shell-bg-subtle)',
        }}
      >
        <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>地址栏与起始页同步生效</span>
        <button
          className="btn sm"
          onClick={() => window.fxkPopover?.action('open-settings-tab', { tab: 'general' })}
        >
          设置管理…
        </button>
      </div>
    </div>
  )
}

/* ==================== 6. 分组快捷入口浮层 ==================== */
const GroupShortcutsCard: React.FC<{ payload: PopoverPayload }> = ({ payload }) => {
  const groupId = String(payload.data?.groupId || '')
  const containerId = String(payload.data?.containerId || '')
  const name = String(payload.data?.groupName || '快捷入口')
  const groupColor = String(payload.data?.groupColor || '#3b82f6')
  const list = (payload.data?.shortcuts as GroupShortcut[]) || []

  const vw = window.innerWidth
  const vh = window.innerHeight
  const cardW = 286
  const maxH = 380
  const a = payload.anchorRect
  let left = a ? a.x + a.width + 10 : 240
  if (left + cardW > vw - 10) left = a ? Math.max(10, a.x - cardW - 10) : vw - cardW - 16
  let top = a ? a.y - 8 : 110
  top = Math.max(10, Math.min(vh - Math.min(maxH, 110 + list.length * 46) - 10, top))

  const hostOf = (url: string) => {
    try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url }
  }
  const letterOf = (s: string) => {
    const m = String(s || '').trim().match(/[\u4e00-\u9fa5A-Za-z0-9]/)
    return (m ? m[0] : '?').toUpperCase()
  }
  const hueOf = (s: string) => {
    let h = 0
    for (const ch of String(s || '')) h = (h * 31 + ch.charCodeAt(0)) % 360
    return `hsl(${h} 58% 46%)`
  }

  return (
    <div className="popover-card" style={{ left, top, width: cardW, maxHeight: Math.min(maxH, vh - top - 12) }}>
      <div className="popover-head" style={{ gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <span style={{ width: 9, height: 9, borderRadius: '50%', background: groupColor, flex: 'none' }} />
          <h4 style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</h4>
        </div>
        <span style={{ fontSize: 11, color: 'var(--text-tertiary)', flex: 'none' }}>{list.length} 个网址</span>
      </div>
      <div className="popover-list">
        {list.length === 0 ? (
          <div className="pop-empty">暂无快捷入口</div>
        ) : (
          list.map((s, idx) => {
            const label = s.name || hostOf(s.url)
            return (
              <div
                key={idx}
                className="pop-row"
                title={s.url}
                onClick={() => window.fxkPopover?.action('open-group-tab', { containerId, groupId, url: s.url })}
              >
                <span
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: 6,
                    background: hueOf(label),
                    color: '#fff',
                    fontSize: 11.5,
                    fontWeight: 650,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flex: 'none',
                  }}
                >
                  {letterOf(label)}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {label}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {hostOf(s.url)}
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '8px 10px',
          borderTop: '1px solid var(--border)',
          background: 'var(--shell-bg-subtle)',
        }}
      >
        <button
          className="btn sm"
          style={{ flex: 1 }}
          onClick={() => window.fxkPopover?.action('open-group-tab', { containerId, groupId, url: '' })}
        >
          <Plus size={13} />
          <span>新建空白页</span>
        </button>
        <button
          className="btn sm"
          onClick={() => window.fxkPopover?.action('open-settings-tab', { tab: 'groups' })}
        >
          设置快捷网站…
        </button>
      </div>
    </div>
  )
}

/* ==================== 7. 保存登录账号密码浮层（原生置顶，不被网页遮挡） ==================== */
const CredPromptCard: React.FC<{ payload: PopoverPayload }> = ({ payload }) => {
  const token = String(payload.data?.token || '')
  const host = String(payload.data?.host || '')
  const username = String(payload.data?.username || '')
  const isUpdate = !!payload.data?.isUpdate

  const resolve = (action: 'save' | 'never' | 'dismiss') => {
    window.fxkPopover?.action('cred-resolve', { token, action })
  }

  return (
    <div
      className="popover-card"
      style={{
        inset: 6,
        padding: '13px 15px 12px',
        justifyContent: 'space-between',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <span
          style={{
            width: 30,
            height: 30,
            borderRadius: 8,
            background: 'var(--accent-soft)',
            color: 'var(--accent)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flex: 'none',
            marginTop: 1,
          }}
        >
          <KeyRound size={16} strokeWidth={1.8} />
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text)' }}>
            {isUpdate ? '更新已保存的密码？' : '记住此账号密码？'}
          </div>
          <div
            style={{
              fontSize: 12,
              color: 'var(--text-secondary)',
              marginTop: 3,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={`${host} · ${username}`}
          >
            {host}{username ? ` · ${username}` : ''}
          </div>
        </div>
        <button className="ico-btn sm" title="关闭" onClick={() => resolve('dismiss')}>
          <X size={14} />
        </button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 12 }}>
        <button className="btn sm" style={{ color: 'var(--text-secondary)' }} onClick={() => resolve('never')}>
          不再提示
        </button>
        <div style={{ display: 'flex', gap: 6 }}>
          <button className="btn sm" onClick={() => resolve('dismiss')}>
            暂不
          </button>
          <button className="btn sm primary" onClick={() => resolve('save')}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}

/* ==================== 9. 新建容器双栏自绘浮层（方案 C） ==================== */
const NewContainerCard: React.FC<{ payload: PopoverPayload }> = ({ payload }) => {
  const isMac = window.fxk.platform === 'darwin'
  const mod = isMac ? '⌘' : 'Ctrl+'
  const [ephemeral, setEphemeral] = useState(false)
  const pos = clampPos(payload.anchorRect, 356, 286, false)

  const usWest = REGION_PROFILES.find((p) => p.id === 'us-west')
  const otherRegions = REGION_PROFILES.filter((p) => p.id !== 'us-west')

  const create = (region: string) => {
    window.fxkPopover?.action('create-container', { region, ephemeral })
  }

  const openCustom = () => {
    window.fxkPopover?.action('menu-cmd', { cmd: 'new-container' })
  }

  return (
    <div className={`popover-card nc-pop${ephemeral ? ' is-temp' : ''}`} style={pos}>
      <div className="nc-pop-head">
        <span className="nc-pop-title">新建隔离容器</span>
        <button
          type="button"
          className={`nc-temp-pill${ephemeral ? ' active' : ''}`}
          title="开启后点击任意卡片将创建纯内存隔离容器，关闭即销毁"
          onClick={() => setEphemeral((v) => !v)}
        >
          <Flame size={12} strokeWidth={2} />
          <span>{ephemeral ? '临时即焚：开' : '临时即焚：关'}</span>
        </button>
      </div>

      <div className="nc-pop-grid">
        <div className="nc-pop-primary">
          <button type="button" className="nc-card" onClick={() => create('us-west')}>
            <div className="nc-card-top">
              <span className="nc-flag">{usWest?.flag || '🇺🇸'}</span>
              {ephemeral
                ? <span className="nc-tag temp">即焚</span>
                : <span className="nc-tag">首选</span>}
            </div>
            <div className="nc-card-title">美区 · 洛杉矶</div>
            <div className="nc-card-sub">en-US · 西岸时区</div>
          </button>

          <button type="button" className="nc-card" onClick={() => create('')}>
            <div className="nc-card-top">
              <span className="nc-ico"><Globe size={15} strokeWidth={1.8} /></span>
              {ephemeral && <span className="nc-tag temp">即焚</span>}
            </div>
            <div className="nc-card-title">标准容器</div>
            <div className="nc-card-sub">跟随本机语言与时区</div>
          </button>
        </div>

        <div className="nc-pop-side">
          <div className="nc-side-label">其他地区</div>
          <div className="nc-side-list">
            {otherRegions.map((p) => {
              const city = p.label.includes('·') ? p.label.split('·')[1].trim().replace(/（.*）/, '') : p.label
              return (
                <button
                  key={p.id}
                  type="button"
                  className="nc-side-item"
                  title={`${p.label}（${p.locale} · ${p.timezone}）`}
                  onClick={() => create(p.id)}
                >
                  <span className="nc-side-name">
                    <span className="nc-side-flag">{p.flag}</span>
                    <span>{city}</span>
                  </span>
                  <span className="nc-side-badge">{p.badge}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>

      <div className="nc-pop-foot">
        <button type="button" className="nc-custom-btn" onClick={openCustom}>
          <SlidersHorizontal size={13} strokeWidth={1.8} />
          <span>高级自定义（名称 / 网址 / 独立代理）…</span>
          <span className="nc-kbd">{mod}N</span>
        </button>
      </div>
    </div>
  )
}
