import React, { useCallback, useEffect, useState } from 'react'
import {
  Bot,
  CircleDot,
  CopyX,
  Pause,
  Play,
  RefreshCw,
  X,
} from 'lucide-react'

interface AgentStatus {
  online: boolean
  port: number | null
  paused: boolean
  activeContainers: number
}

interface AgentDrawerModalProps {
  onClose: () => void
  onToast: (msg: string) => void
}

const UNKNOWN = '未知'

const statusDotColor = (s: AgentStatus): string => {
  if (s.paused) return 'var(--warn, #f59e0b)'
  if (s.online) return 'var(--ok, #22c55e)'
  return 'var(--text-tertiary)'
}

const statusText = (s: AgentStatus): string => {
  if (s.paused) return '已暂停'
  if (s.online && s.port) return `在线 :${s.port}`
  if (s.online) return '在线'
  return '离线'
}

const fmtTime = (at: unknown): string => {
  const n = Number(at)
  if (!Number.isFinite(n) || n <= 0) return ''
  const d = new Date(n)
  const p = (x: number) => String(x).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

const strOf = (v: unknown): string => {
  if (v == null) return ''
  if (typeof v === 'string') return v
  try { return JSON.stringify(v) } catch { return String(v) }
}

export const AgentDrawerModal: React.FC<AgentDrawerModalProps> = ({ onClose, onToast }) => {
  const [status, setStatus] = useState<AgentStatus | null>(null)
  const [ops, setOps] = useState<Array<Record<string, unknown>>>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [st, list] = await Promise.all([
        window.fxk.agent.status().catch(() => null),
        window.fxk.agent.ops(30).catch(() => [] as Array<Record<string, unknown>>),
      ])
      if (st) setStatus({ online: !!st.online, port: st.port ?? null, paused: !!st.paused, activeContainers: st.activeContainers || 0 })
      else setStatus({ online: false, port: null, paused: false, activeContainers: 0 })
      setOps(Array.isArray(list) ? list : [])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Esc 关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  // 操作记录按时间倒序（audit tail 新的在后）
  const ordered = [...ops].reverse()

  const togglePause = async () => {
    const cur = status?.paused ?? false
    setBusy(true)
    try {
      const next = await window.fxk.agent.setPaused(!cur)
      const st: AgentStatus = {
        online: !!(next && next.online),
        port: (next && next.port) || null,
        paused: !!(next && next.paused),
        activeContainers: (next && next.activeContainers) || 0,
      }
      setStatus(st)
      onToast(st.paused ? '已暂停：外部 Agent 写操作将被拦截 (423)' : '已恢复：Agent 操作恢复放行')
    } catch {
      onToast('切换暂停状态失败')
    } finally {
      setBusy(false)
    }
  }

  const paused = !!status?.paused

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-card agent-drawer-card">
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
            <Bot size={16} strokeWidth={1.8} style={{ flex: 'none', color: 'var(--text-secondary)' }} />
            <h3 style={{ margin: 0 }}>智能体活动与控制</h3>
            <span
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 5,
                padding: '2px 8px', borderRadius: 999,
                fontSize: 11, flex: 'none',
                border: '1px solid var(--border)',
                color: 'var(--text-secondary)',
                background: 'color-mix(in srgb, var(--surface) 60%, transparent)',
              }}
              title={status ? statusText(status) : UNKNOWN}
            >
              <CircleDot size={10.5} strokeWidth={2.2} style={{ color: status ? statusDotColor(status) : 'var(--text-tertiary)' }} />
              {status ? statusText(status) : UNKNOWN}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button className="ico-btn sm" title="刷新" onClick={() => void refresh()} disabled={loading}>
              <RefreshCw size={14} strokeWidth={1.8} className={loading ? 'spin' : undefined} />
            </button>
            <button className="ico-btn sm" title="关闭" onClick={onClose}>
              <X size={15} strokeWidth={1.8} />
            </button>
          </div>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              gap: 10, padding: '10px 12px',
              border: '1px solid var(--border)', borderRadius: 'var(--radius-sm, 8px)',
              background: 'color-mix(in srgb, var(--surface) 50%, transparent)',
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                {paused ? 'Agent 写操作已拦截' : 'Agent 写操作正常放行'}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>
                {paused
                  ? '暂停期间外部智能体的写请求将返回 423'
                  : `当前活跃被控容器：${status ? status.activeContainers : 0} 个`}
              </div>
            </div>
            <button
              className="omni-pill-btn"
              style={{ flex: 'none', height: 26, padding: '0 10px', fontSize: 11.5, gap: 5 }}
              title={paused ? '恢复智能体操作' : '暂停智能体操作'}
              disabled={busy}
              onClick={() => void togglePause()}
            >
              {paused ? <Play size={12} strokeWidth={1.9} /> : <Pause size={12} strokeWidth={1.9} />}
              {paused ? '恢复' : '暂停'}
            </button>
          </div>

          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
            近期操作（最近 {ordered.length} 条）
          </div>

          <div className="popover-list" style={{ maxHeight: '46vh', padding: 4 }}>
            {ordered.length === 0 ? (
              <div className="pop-empty">暂无智能体操作记录。</div>
            ) : (
              ordered.map((o, i) => {
                const time = fmtTime(o.at ?? o.ts)
                const action = strOf(o.action || o.op) || UNKNOWN
                const target = strOf(o.container || o.target || o.detail)
                return (
                  <div
                    key={`${time}-${i}-${action}`}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8,
                      padding: '6px 8px', borderRadius: 'var(--radius-sm, 8px)',
                      fontSize: 12,
                    }}
                  >
                    <span style={{ flex: 'none', width: 58, color: 'var(--text-tertiary)', fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                      {time || '--:--:--'}
                    </span>
                    <span
                      style={{
                        flex: 'none', maxWidth: 130,
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        fontSize: 11,
                        padding: '1px 7px', borderRadius: 999,
                        border: '1px solid var(--border)', color: 'var(--text-secondary)',
                      }}
                      title={action}
                    >
                      {action}
                    </span>
                    <span
                      style={{
                        flex: 1, minWidth: 0,
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        color: 'var(--text-secondary)', fontSize: 11.5,
                      }}
                      title={target}
                    >
                      {target || UNKNOWN}
                    </span>
                  </div>
                )
              })
            )}
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: 'flex-start', gap: 6, alignItems: 'center' }}>
          <CopyX size={13} strokeWidth={1.7} style={{ color: 'var(--text-tertiary)', flex: 'none' }} />
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
            审计记录仅本地保留，用于回看智能体最近 30 条动作。
          </span>
        </div>
      </div>
    </div>
  )
}
