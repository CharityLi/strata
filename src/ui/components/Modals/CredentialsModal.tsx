import React, { useEffect, useMemo, useRef, useState } from 'react'
import { X, Eye, EyeOff, Trash2, Copy, Pencil, Check, Plus, Search } from 'lucide-react'
import { FavIcon } from '../FavIcon'
import type { CredentialEntry } from '../../types/fxk'

interface CredentialsModalProps {
  onClose: () => void
  onToast: (msg: string) => void
}

/** 新增态的伪 id（编辑表单复用同一套输入状态） */
const NEW_ID = '__new__'
const MASK = '••••••'
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace'
/** 标签列固定宽度：详情态与编辑态共用，保证冒号与内容左缘在同一条竖线上 */
const LABEL_W = 70
const LABEL_TEXT_W = 54

/** 纯汉字标签文本（通过等宽两端分布渲染，确保 2/3/4 字标签与冒号严丝合缝对齐） */
const L = {
  kind: '类型',
  host: '站点',
  note: '备注名',
  user: '账号',
  pwd: '密码',
  token: '令牌',
  ent: '企业名称',
  entAcc: '企业账号',
  login: '登录账号',
  cert: '开发证书',
}

/** 字符两端对齐标签：2/3/4 字均占满 54px，紧接冒号贴齐右缘 */
const FieldLabel: React.FC<{ text: string }> = ({ text }) => (
  <span style={labelStyle}>
    <span style={{ width: LABEL_TEXT_W, display: 'inline-flex', justifyContent: 'space-between' }}>
      {Array.from(text).map((ch, i) => (
        <span key={i}>{ch}</span>
      ))}
    </span>
    <span>：</span>
  </span>
)

/** 容器登录账号判据：只看网址归属，不看有没有 containerId（ERP/NAS 跑在容器里也不算容器身份） */
const CRM_HOST = /(^|\.)fxiaoke\.(com|cn)$/i
const isContainerEntry = (e: CredentialEntry) => CRM_HOST.test(String(e.host || ''))

/** 展示用域名：去掉协议与路径 */
const cleanHost = (host?: string) =>
  String(host || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '')

const favUrlOf = (e: CredentialEntry) => e.url || (e.host ? 'https://' + e.host : e.origin || '')

const secretText = (v?: string) => (v === undefined ? MASK : v === '' ? '（空）' : v)

const valStyle = (mono: boolean, masked: boolean, dim = false): React.CSSProperties => ({
  minWidth: 0,
  fontSize: 12,
  lineHeight: '25px',
  fontFamily: mono ? MONO : undefined,
  letterSpacing: masked ? 1.5 : 0,
  whiteSpace: masked ? 'nowrap' : 'pre-wrap',
  wordBreak: masked ? 'normal' : 'break-all',
  color: dim ? 'var(--text-secondary)' : 'var(--text)',
})

const labelStyle: React.CSSProperties = {
  width: LABEL_W,
  flex: 'none',
  fontSize: 11.5,
  lineHeight: '25px',
  color: 'var(--text-secondary)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'flex-start',
  whiteSpace: 'nowrap',
  userSelect: 'none',
}

/**
 * 统一字段行：70px 标签列（字符两端对齐 + 冒号贴齐）+ 满宽内容列 + 右侧操作列。
 * 详情态与编辑态共用同一套列宽，所有冒号、所有内容/输入框左缘严格对齐。
 */
const FieldRow: React.FC<{
  label: string
  children: React.ReactNode
  trailing?: React.ReactNode
}> = ({ label, children, trailing }) => (
  <div
    style={{
      display: 'grid',
      gridTemplateColumns: `${LABEL_W}px minmax(0, 1fr) auto`,
      alignItems: 'center',
      columnGap: 6,
      width: '100%',
      minHeight: 25,
    }}
  >
    <FieldLabel text={label} />
    <div style={{ minWidth: 0, display: 'flex', alignItems: 'center' }}>{children}</div>
    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 'none' }}>{trailing}</div>
  </div>
)

/** 编辑态单列字段行：左等宽标签 + 右满宽控件，绝不留空洞 */
const EditRow: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div
    style={{
      display: 'grid',
      gridTemplateColumns: `${LABEL_W}px minmax(0, 1fr)`,
      alignItems: 'center',
      columnGap: 6,
      width: '100%',
    }}
  >
    <FieldLabel text={label} />
    <div style={{ minWidth: 0, display: 'flex', width: '100%' }}>{children}</div>
  </div>
)

const CopyBtn: React.FC<{ onCopy: () => void }> = ({ onCopy }) => (
  <button className="ico-btn sm" title="复制" onClick={onCopy}>
    <Copy size={13.5} />
  </button>
)

/** 分组标题 + 数量徽标 */
const GroupHead: React.FC<{ title: string; count: number }> = ({ title, count }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '4px 2px 8px' }}>
    <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text)' }}>{title}</span>
    <span
      style={{
        fontSize: 10.5,
        lineHeight: '16px',
        padding: '0 6px',
        borderRadius: 999,
        border: '1px solid var(--border)',
        color: 'var(--text-secondary)',
      }}
    >
      {count}
    </span>
  </div>
)

export const CredentialsModal: React.FC<CredentialsModalProps> = ({ onClose, onToast }) => {
  const [list, setList] = useState<CredentialEntry[]>([])
  const [revealed, setRevealed] = useState<Record<string, string>>({})
  const [revealedTokens, setRevealedTokens] = useState<Record<string, string>>({})
  const [revealedCerts, setRevealedCerts] = useState<Record<string, string>>({})
  const [editingId, setEditingId] = useState<string | null>(null)
  const [confirmDelId, setConfirmDelId] = useState<string | null>(null)
  const [query, setQuery] = useState('')

  // 容器上下文：名称兜底 / 主题色 / 哪些容器配了开发者证书
  const [containerNames, setContainerNames] = useState<Record<string, string>>({})
  const [containerColors, setContainerColors] = useState<Record<string, string>>({})
  const [certContainers, setCertContainers] = useState<Record<string, boolean>>({})

  // 编辑/新增表单
  const [newKind, setNewKind] = useState<'site' | 'container'>('site')
  const [showNewToken, setShowNewToken] = useState(false)
  const [editHost, setEditHost] = useState('')
  const [editLabel, setEditLabel] = useState('')
  const [editEnt, setEditEnt] = useState('')
  const [editAccount, setEditAccount] = useState('')
  const [editUser, setEditUser] = useState('')
  const [editPwd, setEditPwd] = useState('')
  const [editToken, setEditToken] = useState('')
  const [editCert, setEditCert] = useState('')
  const [origPwd, setOrigPwd] = useState('')
  const [origToken, setOrigToken] = useState('')
  const [origCert, setOrigCert] = useState('')
  /** 唯一小眼睛在编辑态的统一开关：控制表单内密码/证书/令牌全部明文或全部遮罩 */
  const [editSecretVisible, setEditSecretVisible] = useState(false)

  // 竞态守卫：每次进入编辑态递增；异步回填前校验仍是同一条编辑态
  const editReqRef = useRef(0)
  // 用户是否已手动改过某个密文字段（改过就不再被异步回填覆盖）
  const touchedRef = useRef<{ pwd: boolean; token: boolean; cert: boolean }>({
    pwd: false,
    token: false,
    cert: false,
  })
  // 详情态整体展开的竞态守卫
  const revealReqRef = useRef(0)

  const load = async () => {
    try {
      const items = await window.fxk.cred.list({ reveal: false })
      setList(items || [])
    } catch {}
  }

  useEffect(() => { void load() }, [])

  // 打开即收集容器上下文（名称兜底 + 颜色 + 证书可用性），证书正文仍然按需解密
  useEffect(() => {
    const run = async () => {
      try {
        const st = await window.fxk.state?.()
        const names: Record<string, string> = {}
        const colors: Record<string, string> = {}
        const certs: Record<string, boolean> = {}
        for (const c of st?.containers || []) {
          if (c.id) {
            if (c.name) names[c.id] = c.name
            if (c.color) colors[c.id] = c.color
            if (c.hasCertificate) certs[c.id] = true
          }
        }
        setContainerNames(names)
        setContainerColors(colors)
        setCertContainers(certs)
      } catch {}
    }
    void run()
  }, [])

  const resetForm = () => {
    setEditHost('')
    setEditLabel('')
    setEditEnt('')
    setEditAccount('')
    setEditUser('')
    setEditPwd('')
    setEditToken('')
    setEditCert('')
    setOrigPwd('')
    setOrigToken('')
    setOrigCert('')
    setEditSecretVisible(false)
    setShowNewToken(false)
    setNewKind('site')
    touchedRef.current = { pwd: false, token: false, cert: false }
  }

  /** 退出编辑：同时让在途的异步回填失效 */
  const cancelEdit = () => {
    editReqRef.current++
    setEditingId(null)
    resetForm()
  }

  // Esc 优先级：先取消删除确认 → 再退出编辑 → 最后才关弹窗
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (confirmDelId) { setConfirmDelId(null); return }
      if (editingId) { cancelEdit(); return }
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editingId, confirmDelId, onClose])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return list
    return list.filter((c) =>
      [c.host, c.origin, c.label, c.enterprise, c.enterpriseAccount, c.account, c.username, c.containerName]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    )
  }, [list, query])

  // 两大区块：容器登录账号 / 网页已保存密码（搜索同时作用于两组）
  const groups = useMemo(() => {
    const container: CredentialEntry[] = []
    const site: CredentialEntry[] = []
    for (const c of filtered) (isContainerEntry(c) ? container : site).push(c)
    return { container, site }
  }, [filtered])

  const cnameOf = (c: CredentialEntry) => c.containerName || containerNames[c.containerId || ''] || ''

  /** 点「修改」：按需拉回原密码 / 原开发证书 / 原令牌，默认遮罩，小眼睛一点看原文 */
  const startEdit = async (c: CredentialEntry) => {
    const reqId = ++editReqRef.current
    const isContainer = isContainerEntry(c)
    const canCert = isContainer && !!c.containerId && !!certContainers[c.containerId]
    touchedRef.current = { pwd: false, token: false, cert: false }

    setConfirmDelId(null)
    setEditingId(c.id)
    setEditHost(c.host || '')
    setEditLabel(c.label || '')
    setEditEnt(isContainer ? c.enterprise || '' : '')
    setEditAccount(isContainer ? c.account || c.enterpriseAccount || '' : '')
    setEditUser(c.username || '')
    setEditPwd('')
    setEditToken('')
    setEditCert('')
    setOrigPwd('')
    setOrigToken('')
    setOrigCert('')
    setEditSecretVisible(false)
    setShowNewToken(false)

    let pwd = ''
    try { pwd = (await window.fxk.cred.reveal(c.id)) || '' } catch {}

    let cert = ''
    if (canCert && c.containerId) {
      try { cert = (await window.fxk.getCertificate(c.containerId)) || '' } catch {}
    }

    let tok = ''
    if (c.hasToken) {
      try {
        const res = await window.fxk.cred.revealToken(c.id)
        tok = res && !res.empty ? res.token || '' : ''
      } catch {}
    }

    // 竞态守卫：已切换条目 / 已退出编辑 / 用户已手动改过 → 不回填
    if (editReqRef.current !== reqId) return
    const touched = touchedRef.current
    setOrigPwd(pwd)
    setOrigToken(tok)
    setOrigCert(cert)
    if (!touched.pwd) setEditPwd(pwd)
    if (!touched.token) setEditToken(tok)
    if (!touched.cert) setEditCert(cert)
  }

  const startAdd = () => {
    editReqRef.current++
    setConfirmDelId(null)
    resetForm()
    setEditingId(NEW_ID)
  }

  /** 保存后必须清掉明文缓存，否则再点小眼睛看到的是旧密码 */
  const clearSecretCache = (id: string) => {
    setRevealed((prev) => { const n = { ...prev }; delete n[id]; return n })
    setRevealedTokens((prev) => { const n = { ...prev }; delete n[id]; return n })
    setRevealedCerts((prev) => { const n = { ...prev }; delete n[id]; return n })
  }

  const saveEdit = async (c: CredentialEntry) => {
    const isContainer = isContainerEntry(c)
    const username = editUser.trim()
    if (!username) { onToast('请填写账号'); return }
    const patch: Partial<CredentialEntry> = {
      username,
      label: editLabel.trim(),
    }
    if (isContainer) {
      const account = editAccount.trim()
      patch.account = account
      patch.enterprise = editEnt.trim()
      patch.mode = account ? 'enterprise' : 'phone'
    }
    if (editPwd !== origPwd) patch.password = editPwd
    if (editToken !== origToken) patch.token = editToken
    const res = await window.fxk.cred.update(c.id, patch)
    if (res && res.ok === false) { onToast(res.error || '保存失败'); return }
    // 开发证书挂在容器上：有变化才同步写回，并同步刷新证书状态
    if (isContainer && c.containerId && editCert !== origCert) {
      const nextCert = editCert.trim()
      try {
        await window.fxk.setCertificate(c.containerId, nextCert)
        setCertContainers((prev) => ({ ...prev, [c.containerId as string]: !!nextCert }))
      } catch {}
    }
    clearSecretCache(c.id)
    editReqRef.current++
    setEditingId(null)
    resetForm()
    await load()
    onToast('已保存')
  }

  const saveNew = async () => {
    const isContainer = newKind === 'container'
    const host = (isContainer ? editHost.trim() || 'www.fxiaoke.com' : editHost.trim()).toLowerCase()
    const username = editUser.trim()
    if (!host) { onToast('请填写站点，例如 www.fxiaoke.com'); return }
    if (!username) { onToast('请填写账号'); return }
    if (!editPwd && !editToken) { onToast('密码与令牌至少填一项'); return }
    const account = isContainer ? editAccount.trim() : ''
    const res = await window.fxk.cred.save({
      host,
      username,
      password: editPwd,
      token: editToken,
      label: editLabel.trim(),
      enterprise: isContainer ? editEnt.trim() : '',
      account,
      mode: account ? 'enterprise' : 'phone',
      origin: 'https://' + host,
    })
    if (!res || res.ok === false) { onToast(res?.error || '添加失败'); return }
    editReqRef.current++
    setEditingId(null)
    resetForm()
    await load()
    onToast('已添加')
  }

  /**
   * 卡片头部唯一的小眼睛：
   * - 详情态：一次性展开/收起该卡片全部加密字段（密码 + 开发证书 + 令牌）
   * - 编辑态：同步切换表单内全部密码/证书/令牌输入框的明文与遮罩
   */
  const toggleCardSecrets = async (c: CredentialEntry) => {
    if (editingId === c.id) { setEditSecretVisible((v) => !v); return }
    const anyShown =
      revealed[c.id] !== undefined ||
      revealedTokens[c.id] !== undefined ||
      revealedCerts[c.id] !== undefined
    if (anyShown) { clearSecretCache(c.id); return }

    const canCert = !!c.containerId && !!certContainers[c.containerId]
    const reqId = ++revealReqRef.current

    let pwd = ''
    try { pwd = (await window.fxk.cred.reveal(c.id)) ?? '' } catch {}

    let cert: string | undefined
    if (canCert && c.containerId) {
      try { cert = (await window.fxk.getCertificate(c.containerId)) || '' } catch {}
    }

    let tok: string | undefined
    if (c.hasToken) {
      try {
        const res = await window.fxk.cred.revealToken(c.id)
        tok = res && !res.empty ? res.token || '' : ''
      } catch {}
    }

    if (revealReqRef.current !== reqId) return
    setRevealed((prev) => ({ ...prev, [c.id]: pwd }))
    if (cert !== undefined) setRevealedCerts((prev) => ({ ...prev, [c.id]: cert as string }))
    if (tok !== undefined) setRevealedTokens((prev) => ({ ...prev, [c.id]: tok as string }))
  }

  const copyPwd = async (c: CredentialEntry) => {
    const real = revealed[c.id] ?? (await window.fxk.cred.reveal(c.id)) ?? ''
    if (!real) { onToast('密码为空或旧密文无法读取，请重新编辑保存'); return }
    try { await navigator.clipboard.writeText(real); onToast('已复制密码') } catch { onToast('复制失败') }
  }

  const copyToken = async (c: CredentialEntry) => {
    let real = revealedTokens[c.id]
    if (real === undefined) {
      const res = await window.fxk.cred.revealToken(c.id)
      if (!res || res.empty) { onToast('令牌为空或旧密文无法读取，请重新编辑保存'); return }
      real = res.token || ''
      setRevealedTokens((prev) => ({ ...prev, [c.id]: real as string }))
    }
    if (!real) { onToast('令牌为空或旧密文无法读取，请重新编辑保存'); return }
    try { await navigator.clipboard.writeText(real); onToast('已复制令牌') } catch { onToast('复制失败') }
  }

  /** 开发者证书存在容器上（加密），复制时按需解密 */
  const copyCert = async (c: CredentialEntry) => {
    let real = revealedCerts[c.id]
    if (real === undefined) {
      if (!c.containerId) { onToast('这条没有关联容器'); return }
      try { real = (await window.fxk.getCertificate(c.containerId)) || '' } catch {}
      if (real) setRevealedCerts((prev) => ({ ...prev, [c.id]: real as string }))
    }
    if (!real) { onToast('该容器未配置开发者证书'); return }
    try { await navigator.clipboard.writeText(real); onToast('已复制证书') } catch { onToast('复制失败') }
  }

  /** 编辑/新增表单：外层纵向单列 flex，每行由 EditRow 内部负责 70px 标签 + 满宽控件 */
  const renderForm = (isNew: boolean, target?: CredentialEntry) => {
    const isContainer = isNew ? newKind === 'container' : !!target && isContainerEntry(target)
    const showTokenField = isNew ? showNewToken : !!target?.hasToken
    const canCert = !isNew && isContainer && !!target?.containerId
    // 网页级卡片备注名即顶部主标题；容器级卡片顶行显示容器名，不再重复编辑备注名
    const showLabelField = isNew || !isContainer
    const certPlaceholder = '开发证书（PEM 全文，点击卡片右上角小眼睛查看）'

    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          paddingTop: 6,
          width: '100%',
        }}
      >
        {isNew && (
          <EditRow label={L.kind}>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className={`btn sm${newKind === 'site' ? ' primary' : ''}`}
                onClick={() => setNewKind('site')}
              >
                网页账号
              </button>
              <button
                className={`btn sm${newKind === 'container' ? ' primary' : ''}`}
                onClick={() => { setNewKind('container'); setShowNewToken(true) }}
              >
                容器账号
              </button>
            </div>
          </EditRow>
        )}

        {isNew && (
          <EditRow label={L.host}>
            <input
              className="field-input"
              placeholder={isContainer ? '站点（默认 www.fxiaoke.com）' : '站点（必填，如 github.com）'}
              value={editHost}
              onChange={(e) => setEditHost(e.target.value)}
            />
          </EditRow>
        )}

        {showLabelField && (
          <EditRow label={L.note}>
            <input
              className="field-input"
              placeholder="备注名（可选，修改后直接更新卡片标题）"
              value={editLabel}
              onChange={(e) => setEditLabel(e.target.value)}
            />
          </EditRow>
        )}

        {isContainer && (
          <EditRow label={L.ent}>
            <input
              className="field-input"
              placeholder="企业名称（可选）"
              value={editEnt}
              onChange={(e) => setEditEnt(e.target.value)}
            />
          </EditRow>
        )}

        {isContainer && (
          <EditRow label={L.entAcc}>
            <input
              className="field-input"
              placeholder="企业账号（可选，如 acepet）"
              value={editAccount}
              onChange={(e) => setEditAccount(e.target.value)}
            />
          </EditRow>
        )}

        <EditRow label={isContainer ? L.login : L.user}>
          <input
            className="field-input"
            placeholder={isContainer ? '用户名 / 手机号 / 邮箱（必填）' : '账号（必填）'}
            value={editUser}
            onChange={(e) => setEditUser(e.target.value)}
          />
        </EditRow>

        <EditRow label={L.pwd}>
          <input
            className="field-input"
            type={editSecretVisible ? 'text' : 'password'}
            autoComplete="off"
            placeholder="密码"
            value={editPwd}
            onChange={(e) => {
              touchedRef.current.pwd = true
              setEditPwd(e.target.value)
            }}
          />
        </EditRow>

        {canCert && (
          <EditRow label={L.cert}>
            {editSecretVisible ? (
              <textarea
                className="field-textarea"
                rows={3}
                style={{ fontFamily: MONO, fontSize: 11.5, lineHeight: '17px', resize: 'vertical' }}
                placeholder={certPlaceholder}
                value={editCert}
                onChange={(e) => {
                  touchedRef.current.cert = true
                  setEditCert(e.target.value)
                }}
              />
            ) : (
              <input
                className="field-input"
                type="password"
                autoComplete="off"
                placeholder={certPlaceholder}
                value={editCert}
                onChange={(e) => {
                  touchedRef.current.cert = true
                  setEditCert(e.target.value)
                }}
              />
            )}
          </EditRow>
        )}

        {showTokenField ? (
          <EditRow label={L.token}>
            <input
              className="field-input"
              type={editSecretVisible ? 'text' : 'password'}
              autoComplete="off"
              placeholder={isNew ? '令牌 Token（可选）' : '令牌 Token'}
              value={editToken}
              onChange={(e) => {
                touchedRef.current.token = true
                setEditToken(e.target.value)
              }}
            />
          </EditRow>
        ) : isNew ? (
          <EditRow label={L.token}>
            <button className="btn sm" style={{ justifySelf: 'start' }} onClick={() => setShowNewToken(true)}>
              <Plus size={12} /> 添加令牌（可选）
            </button>
          </EditRow>
        ) : null}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 2, width: '100%' }}>
          <button className="btn sm" onClick={cancelEdit}>取消</button>
          <button
            className="btn sm primary"
            onClick={() => void (isNew ? saveNew() : target ? saveEdit(target) : undefined)}
          >
            <Check size={13} /> {isNew ? '添加' : '保存'}
          </button>
        </div>
      </div>
    )
  }

  const renderCard = (c: CredentialEntry, kind: 'container' | 'site') => {
    const isEdit = editingId === c.id
    const cname = cnameOf(c)
    const dot = containerColors[c.containerId || '']
    const canCert = !!c.containerId && !!certContainers[c.containerId]
    const host = cleanHost(c.host)
    const bare = (s: string) => s.toLowerCase().replace(/^www\./, '')

    // 顶行：备注名优先当主标题，没有备注名就只显示一次域名（去重 www. 差异，绝不重复两遍）
    const primary = kind === 'container'
      ? (cname || c.label || host || '未知容器')
      : (c.label || host || '未知站点')
    const subHost = host && bare(host) !== bare(primary) ? host : ''
    // 容器胶囊：容器级顶行本身就是容器名，不再重复挂胶囊
    const pill = kind === 'container' ? '' : (cname && cname !== primary ? cname : '')

    const anyShown =
      revealed[c.id] !== undefined ||
      revealedTokens[c.id] !== undefined ||
      revealedCerts[c.id] !== undefined
    const eyeOn = isEdit ? editSecretVisible : anyShown
    const pwdShown = revealed[c.id]
    const certShown = revealedCerts[c.id]
    const tokenShown = revealedTokens[c.id]

    return (
      <div key={c.id} className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
        {/* 顶行（满宽）：图标 + 名称 + 副域名 + 容器胶囊 ←→ [👁] [✎] [🗑] 三枚等尺寸贴右缘 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
          <FavIcon url={favUrlOf(c)} size={18} />
          <span
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: 'var(--text)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              flex: '0 1 auto',
              minWidth: 0,
            }}
          >
            {primary}
          </span>
          {subHost ? (
            <span
              style={{
                fontSize: 11.5,
                color: 'var(--text-secondary)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                flex: '0 1 auto',
                minWidth: 0,
              }}
            >
              {subHost}
            </span>
          ) : null}
          {pill ? (
            <span
              title="所属容器"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                flex: 'none',
                fontSize: 10.5,
                padding: '1px 7px',
                borderRadius: 999,
                border: '1px solid var(--border)',
                color: 'var(--text-secondary)',
              }}
            >
              {dot ? <i style={{ width: 6, height: 6, borderRadius: '50%', background: dot, display: 'block' }} /> : null}
              {pill}
            </span>
          ) : null}
          <div style={{ flex: '1 1 auto', minWidth: 0 }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 'none' }}>
            <button
              className={`ico-btn sm${eyeOn ? ' active' : ''}`}
              title={eyeOn ? '隐藏全部密文' : '显示全部密文（密码 / 证书 / 令牌）'}
              onClick={() => void toggleCardSecrets(c)}
            >
              {eyeOn ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
            <button
              className={`ico-btn sm${isEdit ? ' active' : ''}`}
              title={isEdit ? '收起修改' : '修改'}
              onClick={() => (isEdit ? cancelEdit() : void startEdit(c))}
            >
              <Pencil size={13.5} />
            </button>
            {confirmDelId === c.id ? (
              <button
                className="ico-btn sm"
                title="确认删除（Esc 取消）"
                style={{ color: 'var(--danger)' }}
                onClick={async () => {
                  await window.fxk.cred.remove(c.id)
                  clearSecretCache(c.id)
                  setConfirmDelId(null)
                  await load()
                  onToast('已删除')
                }}
              >
                <Check size={14} />
              </button>
            ) : (
              <button
                className="ico-btn sm"
                title="删除"
                onClick={() => { setConfirmDelId(c.id); if (editingId) cancelEdit() }}
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        </div>

        {/* 详情态：统一单列网格，冒号与内容左缘全部对齐 */}
        {!isEdit && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: '100%' }}>
            {kind === 'container' ? (
              <>
                <FieldRow label={L.ent}>
                  <span style={valStyle(false, false, !c.enterprise)}>
                    {c.enterprise || '未填写'}
                  </span>
                </FieldRow>
                <FieldRow label={L.entAcc}>
                  <span style={valStyle(false, false, !(c.account || c.enterpriseAccount))}>
                    {c.account || c.enterpriseAccount || '未填写'}
                  </span>
                </FieldRow>
                <FieldRow label={L.login}>
                  <span style={valStyle(false, false, !c.username)}>{c.username || '未填写'}</span>
                </FieldRow>
                <FieldRow
                  label={L.pwd}
                  trailing={<CopyBtn onCopy={() => void copyPwd(c)} />}
                >
                  <span style={valStyle(true, pwdShown === undefined, pwdShown === '')}>
                    {secretText(pwdShown)}
                  </span>
                </FieldRow>
                <FieldRow
                  label={L.cert}
                  trailing={canCert ? <CopyBtn onCopy={() => void copyCert(c)} /> : undefined}
                >
                  {canCert ? (
                    <span style={valStyle(true, certShown === undefined, certShown === '')}>
                      {secretText(certShown)}
                    </span>
                  ) : (
                    <span style={valStyle(false, false, true)}>未配置</span>
                  )}
                </FieldRow>
                {c.hasToken ? (
                  <FieldRow label={L.token} trailing={<CopyBtn onCopy={() => void copyToken(c)} />}>
                    <span style={valStyle(true, tokenShown === undefined, tokenShown === '')}>
                      {secretText(tokenShown)}
                    </span>
                  </FieldRow>
                ) : null}
              </>
            ) : (
              <>
                <FieldRow label={L.user}>
                  <span style={valStyle(false, false, !c.username)}>{c.username || '未填写'}</span>
                </FieldRow>
                <FieldRow label={L.pwd} trailing={<CopyBtn onCopy={() => void copyPwd(c)} />}>
                  <span style={valStyle(true, pwdShown === undefined, pwdShown === '')}>
                    {secretText(pwdShown)}
                  </span>
                </FieldRow>
                {c.hasToken ? (
                  <FieldRow label={L.token} trailing={<CopyBtn onCopy={() => void copyToken(c)} />}>
                    <span style={valStyle(true, tokenShown === undefined, tokenShown === '')}>
                      {secretText(tokenShown)}
                    </span>
                  </FieldRow>
                ) : null}
              </>
            )}
          </div>
        )}

        {isEdit && renderForm(false, c)}
      </div>
    )
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        // 编辑中/删除确认中误点遮罩不关窗，避免丢数据
        if (e.target === e.currentTarget && !editingId && !confirmDelId) onClose()
      }}
    >
      <div className="modal-card wide" style={{ height: 560 }}>
        <div className="modal-header">
          <h3>已保存的密码</h3>
          <button className="ico-btn sm" onClick={onClose}><X size={16} /></button>
        </div>

        {/* 顶部：搜索过滤 + 手动添加 */}
        <div style={{ display: 'flex', gap: 8, padding: '10px 18px 0', alignItems: 'center' }}>
          <div style={{ position: 'relative', flex: 1, display: 'flex' }}>
            <Search
              size={13.5}
              style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-secondary)' }}
            />
            <input
              className="field-input"
              style={{ paddingLeft: 28 }}
              placeholder="搜索站点 / 账号 / 企业 / 备注名"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button
            className="btn sm primary"
            style={{ flex: 'none', whiteSpace: 'nowrap' }}
            onClick={() => (editingId === NEW_ID ? cancelEdit() : startAdd())}
          >
            <Plus size={13} /> 手动添加
          </button>
        </div>

        <div className="modal-body">
          {editingId === NEW_ID && (
            <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
                <span className="setting-item-title" style={{ flex: '1 1 auto' }}>手动添加一条凭据</span>
                <button
                  className={`ico-btn sm${editSecretVisible ? ' active' : ''}`}
                  title={editSecretVisible ? '隐藏密码 / 令牌' : '显示密码 / 令牌'}
                  onClick={() => setEditSecretVisible((v) => !v)}
                >
                  {editSecretVisible ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
              {renderForm(true)}
            </div>
          )}

          {filtered.length === 0 ? (
            <div className="pop-empty">{list.length === 0 ? '暂无密码' : '没有匹配的条目'}</div>
          ) : (
            <>
              {groups.container.length > 0 && (
                <>
                  <GroupHead title="容器登录账号" count={groups.container.length} />
                  {groups.container.map((c) => renderCard(c, 'container'))}
                </>
              )}
              {groups.site.length > 0 && (
                <>
                  <GroupHead title="网页已保存密码" count={groups.site.length} />
                  {groups.site.map((c) => renderCard(c, 'site'))}
                </>
              )}
            </>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn primary" onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  )
}
