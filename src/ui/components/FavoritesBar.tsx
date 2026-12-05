import React from 'react'
import { Folder } from 'lucide-react'
import type { FavItem, FavSnapshot, NativeMenuItem } from '../types/fxk'
import { FavIcon } from './FavIcon'

interface FavoritesBarProps {
  visible: boolean
  favorites: FavSnapshot
  hostIcons?: Record<string, string>
  onNavigate: (url: string) => void
  onOpenNewTab: (url: string) => void
  onEditFav: (fav: FavItem) => void
  onOpenFavoritesPopover: (anchor: HTMLElement | null) => void
  onRefreshFavs: () => void
}

export const FavoritesBar: React.FC<FavoritesBarProps> = ({
  visible,
  favorites,
  hostIcons,
  onNavigate,
  onOpenNewTab,
  onEditFav,
  onOpenFavoritesPopover,
  onRefreshFavs,
}) => {
  if (!visible) return null

  const isBar = (v?: string | null) => !v || v === 'bar'
  const rootFolders = (favorites.folders || []).filter((f) => isBar(f.parentId))
  const rootItems = (favorites.items || []).filter((it) => isBar(it.folderId))

  if (!rootFolders.length && !rootItems.length) return null

  const handleItemMenu = async (e: React.MouseEvent, item: FavItem) => {
    e.preventDefault()
    const menu: NativeMenuItem[] = [
      { id: 'current', label: '在当前页签打开' },
      { id: 'edit', label: '编辑…' },
      { type: 'separator' },
      { id: 'remove', label: '删除' },
    ]
    const picked = await window.fxk.popupMenu(menu, { x: e.clientX, y: e.clientY })
    if (!picked) return
    if (picked.id === 'current') onNavigate(item.url)
    else if (picked.id === 'edit') onEditFav(item)
    else if (picked.id === 'remove') {
      await window.fxk.fav.remove(item.id)
      onRefreshFavs()
    }
  }

  return (
    <div className="favbar">
      {rootFolders.map((folder) => (
        <button
          key={folder.id}
          className="fav-chip"
          title={folder.name}
          onClick={(e) => onOpenFavoritesPopover(e.currentTarget)}
        >
          <Folder size={13.5} strokeWidth={1.6} />
          <span>{folder.name}</span>
        </button>
      ))}
      {rootItems.map((item) => (
        <button
          key={item.id}
          className="fav-chip"
          title={`${item.title}\n${item.url}`}
          onClick={() => onOpenNewTab(item.url)}
          onContextMenu={(e) => void handleItemMenu(e, item)}
        >
          <FavIcon url={item.url} favicon={item.favicon} hostIcons={hostIcons} size={14} />
          <span>{item.title || item.url}</span>
        </button>
      ))}
    </div>
  )
}
