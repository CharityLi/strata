import React, { useEffect, useMemo, useState } from 'react'
import { Search, Globe } from 'lucide-react'
import type { ContainerItem, TabItem } from '../../types/fxk'
import { cleanTabTitle, containerColorOf } from '../../constants/themes'

interface PaletteModalProps {
  containers: ContainerItem[]
  stripTitleBadge?: boolean
  onClose: () => void
}

interface Hit {
  container: ContainerItem
  tab: TabItem
}

export const PaletteModal: React.FC<PaletteModalProps> = ({ containers, stripTitleBadge = false, onClose }) => {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)

  const hits = useMemo<Hit[]>(() => {
    const q = query.trim().toLowerCase()
    const out: Hit[] = []
    for (const c of containers) {
      if (c.sleeping) continue
      for (const t of c.tabs || []) {
        const hay = `${c.name} ${t.title || ''} ${t.url || ''}`.toLowerCase()
        if (!q || hay.includes(q)) out.push({ container: c, tab: t })
      }
    }
    return out.slice(0, 80)
  }, [containers, query])

  useEffect(() => { setIndex(0) }, [query])

  const jump = async (hit: Hit) => {
    await window.fxk.activateContainer(hit.container.id)
    await window.fxk.activateTab(hit.container.id, hit.tab.id)
    onClose()
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-card palette-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', borderBottom: '1px solid var(--border)' }}>
          <Search size={16} style={{ color: 'var(--text-tertiary)', flex: 'none' }} />
          <input
            className="omni-input"
            style={{ fontSize: 14 }}
            placeholder="搜索所有容器与标签页… (↑↓ 选择，Enter 直达)"
            value={query}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose()
              else if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(hits.length - 1, i + 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)) }
              else if (e.key === 'Enter' && hits[index]) { e.preventDefault(); void jump(hits[index]) }
            }}
          />
          <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{hits.length} 项</span>
        </div>

        <div className="popover-list" style={{ maxHeight: 420 }}>
          {hits.length === 0 ? (
            <div className="pop-empty">没有匹配的标签页。</div>
          ) : (
            hits.map((h, i) => (
              <div
                key={`${h.container.id}-${h.tab.id}`}
                className={`pop-row${i === index ? ' active' : ''}`}
                onMouseEnter={() => setIndex(i)}
                onClick={() => void jump(h)}
              >
                {h.tab.favicon ? (
                  <img src={h.tab.favicon} alt="" style={{ width: 15, height: 15, borderRadius: 3, flex: 'none' }} />
                ) : (
                  <Globe size={14} style={{ flex: 'none', color: 'var(--text-tertiary)' }} />
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {cleanTabTitle(h.tab.title, stripTitleBadge) || h.tab.url || '新标签页'}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {h.tab.url}
                  </div>
                </div>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-secondary)', flex: 'none' }}>
                  <span style={{ width: 7, height: 7, borderRadius: '50%', background: containerColorOf(h.container) }} />
                  {h.container.name}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
