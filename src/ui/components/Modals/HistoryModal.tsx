import React, { useEffect, useState } from 'react'
import { X, Trash2, Search } from 'lucide-react'
import type { HistoryItem } from '../../types/fxk'
import { FavIcon } from '../FavIcon'

interface HistoryModalProps {
  containerId: string | null
  onOpenUrl: (url: string) => void
  onClose: () => void
  onToast: (msg: string) => void
}

export const HistoryModal: React.FC<HistoryModalProps> = ({
  containerId,
  onOpenUrl,
  onClose,
  onToast,
}) => {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<HistoryItem[]>([])
  const [confirmClear, setConfirmClear] = useState(false)

  const load = async (q: string) => {
    try {
      const r = await window.fxk.history.list({ query: q, limit: 200, containerId })
      setItems(r?.items || [])
    } catch {}
  }

  useEffect(() => { void load(query) }, [query, containerId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-card wide">
        <div className="modal-header">
          <h3>历史记录</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{ position: 'relative', width: 240 }}>
              <Search size={14} style={{ position: 'absolute', left: 9, top: 9, color: 'var(--text-tertiary)' }} />
              <input
                className="field-input"
                style={{ paddingLeft: 30 }}
                placeholder="搜索历史记录"
                value={query}
                autoFocus
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            {confirmClear ? (
              <>
                <button
                  className="btn sm danger"
                  onClick={async () => {
                    await window.fxk.history.clear('all', containerId)
                    setConfirmClear(false)
                    await load(query)
                    onToast('已清除历史')
                  }}
                >
                  确认清除
                </button>
                <button className="btn sm" onClick={() => setConfirmClear(false)}>取消</button>
              </>
            ) : (
              <button className="btn sm danger" onClick={() => setConfirmClear(true)}>
                清除历史
              </button>
            )}
            <button className="ico-btn sm" onClick={onClose}><X size={16} /></button>
          </div>
        </div>

        <div className="modal-body" style={{ padding: '8px 10px' }}>
          {items.length === 0 ? (
            <div className="pop-empty">暂无历史记录。</div>
          ) : (
            items.map((it) => (
              <div
                key={it.id}
                className="pop-row"
                onClick={() => { onOpenUrl(it.url); onClose() }}
              >
                <FavIcon url={it.url} size={14} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {it.title || it.url}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {it.url}
                  </div>
                </div>
                <span style={{ fontSize: 11, color: 'var(--text-tertiary)', flex: 'none' }}>
                  {new Date(it.visitedAt).toLocaleString()}
                </span>
                <button
                  className="ico-btn sm"
                  title="删除记录"
                  onClick={async (e) => {
                    e.stopPropagation()
                    await window.fxk.history.remove(it.id)
                    await load(query)
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
