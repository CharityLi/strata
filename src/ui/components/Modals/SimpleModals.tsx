import React, { useEffect, useState } from 'react'
import { Copy, Eye, EyeOff, X } from 'lucide-react'
import type { ContainerItem, FavItem, FavSnapshot } from '../../types/fxk'
import type { PromptDialogState } from '../../store/useBrowserStore'
import { REGION_PROFILES, getRegionProfile } from '../../../shared/region-profiles.js'

export const PromptModal: React.FC<{
  dialog: PromptDialogState
  onClose: () => void
}> = ({ dialog, onClose }) => {
  const [val, setVal] = useState(dialog.initialValue || '')

  const submit = async () => {
    const v = val.trim()
    if (!v) return
    try {
      await dialog.onSubmit(v)
      onClose()
    } catch (e) {
      // 提交失败时保持弹窗打开，避免静默关闭丢失用户输入
      console.error('[prompt] submit failed', e)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-card" style={{ width: 360 }}>
        <div className="modal-header">
          <h3>{dialog.title}</h3>
          <button className="ico-btn sm" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="modal-body">
          <input
            className="field-input"
            placeholder={dialog.placeholder || ''}
            value={val}
            autoFocus
            onChange={(e) => setVal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit()
              else if (e.key === 'Escape') onClose()
            }}
          />
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={() => void submit()}>{dialog.confirmLabel || '确定'}</button>
        </div>
      </div>
    </div>
  )
}

const REGION_PILL_LABELS: Record<string, string> = {
  'us-west': '🇺🇸 美西',
  'us-east': '🇺🇸 美东',
  jp: '🇯🇵 日本',
  sg: '🇸🇬 新加坡',
  uk: '🇬🇧 英国',
}

const RegionPillPicker: React.FC<{
  value: string
  onChange: (next: string) => void
}> = ({ value, onChange }) => (
  <div className="region-pill-grid">
    <button
      type="button"
      className={`region-pill${!value ? ' active' : ''}`}
      onClick={() => onChange('')}
    >
      标准（本机）
    </button>
    {REGION_PROFILES.map((p) => (
      <button
        key={p.id}
        type="button"
        title={`${p.label} · ${p.locale} · ${p.timezone}`}
        className={`region-pill${value === p.id ? ' active' : ''}`}
        onClick={() => onChange(p.id)}
      >
        {REGION_PILL_LABELS[p.id] || `${p.flag} ${p.badge}`}
      </button>
    ))}
  </div>
)

export const NewContainerModal: React.FC<{
  onClose: () => void
  onCreated: () => void
}> = ({ onClose, onCreated }) => {
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [proxy, setProxy] = useState('')
  const [region, setRegion] = useState('')
  const [ephemeral, setEphemeral] = useState(false)

  const autoNames = new Set(['', '临时容器', ...REGION_PROFILES.map((p) => p.defaultName)])
  const activeRegion = getRegionProfile(region)

  const selectRegion = (next: string) => {
    setRegion(next)
    const cur = name.trim()
    const profile = getRegionProfile(next)
    if (autoNames.has(cur)) {
      if (profile) setName(profile.defaultName)
      else setName(ephemeral ? '临时容器' : '')
    }
  }

  const toggleEphemeral = (next: boolean) => {
    setEphemeral(next)
    const cur = name.trim()
    // 开启时给个默认名，关闭时若用户没改过就回空，避免误提交
    if (next && !cur) setName('临时容器')
    else if (!next && cur === '临时容器') setName(activeRegion ? activeRegion.defaultName : '')
  }

  const submit = async () => {
    await window.fxk.createContainer({
      name: name.trim() || undefined,
      url: url.trim() || undefined,
      proxy: proxy.trim() || undefined,
      region: region || undefined,
      ephemeral: ephemeral || undefined,
    })
    onCreated()
    onClose()
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-card">
        <div className="modal-header">
          <h3>新建容器</h3>
          <button className="ico-btn sm" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="modal-body">
          <div className="form-row">
            <label>名称</label>
            <input
              className="field-input"
              placeholder="容器名称"
              value={name}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void submit() }}
            />
          </div>
          <div className="form-row">
            <label>容器环境（一键切换地区预设）</label>
            <RegionPillPicker value={region} onChange={selectRegion} />
            {activeRegion && (
              <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.45 }}>
                {activeRegion.label} · 语言 {activeRegion.locale} · 时区 {activeRegion.timezone} · WebRTC 封堵
              </div>
            )}
          </div>
          <div className="form-row">
            <label>起始网址</label>
            <input
              className="field-input"
              placeholder="可选"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>
          <div className="form-row">
            <label>代理</label>
            <input
              className="field-input"
              placeholder="留空跟随系统，例如 socks5://127.0.0.1:7890"
              value={proxy}
              onChange={(e) => setProxy(e.target.value)}
            />
          </div>
          <div className="form-row">
            <label>隔离模式</label>
            <label
              style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12.5, color: 'var(--text)' }}
            >
              <input
                type="checkbox"
                checked={ephemeral}
                onChange={(e) => toggleEphemeral(e.target.checked)}
              />
              <span>一次性临时隔离容器（关闭即彻底销毁 Cookie 与缓存）</span>
            </label>
            {ephemeral && (
              <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                临时容器不落盘、不进入回收站，关闭后无法恢复。
              </div>
            )}
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={() => void submit()}>创建</button>
        </div>
      </div>
    </div>
  )
}

export const ContainerAuthModal: React.FC<{
  container: ContainerItem
  onClose: () => void
  onSaved: () => void
  onToast: (msg: string) => void
}> = ({ container, onClose, onSaved, onToast }) => {
  const [cert, setCert] = useState('')
  const [origCert, setOrigCert] = useState('')
  const [enterprise, setEnterprise] = useState('')
  const [origEnterprise, setOrigEnterprise] = useState('')
  const [enterpriseName, setEnterpriseName] = useState('')
  const [origEnterpriseName, setOrigEnterpriseName] = useState('')
  const [username, setUsername] = useState('')
  const [origUsername, setOrigUsername] = useState('')
  const [password, setPassword] = useState('')
  const [origPassword, setOrigPassword] = useState('')
  // 容器独立代理（F3）：空 = 跟随系统
  const [proxy, setProxy] = useState('')
  const [origProxy, setOrigProxy] = useState('')
  // 容器地区环境预设（语言/时区/定位）：空 = 跟随系统
  const [region, setRegion] = useState('')
  const [origRegion, setOrigRegion] = useState('')
  // 密码与证书默认全部遮罩，小眼睛显式展开
  const [showPwd, setShowPwd] = useState(false)
  const [showCert, setShowCert] = useState(false)

  const copy = async (text: string, label: string) => {
    if (!text) {
      onToast(`${label}为空`)
      return
    }
    try {
      await navigator.clipboard.writeText(text)
      onToast(`已复制${label}`)
    } catch {
      onToast('复制失败')
    }
  }

  useEffect(() => {
    void Promise.all([
      window.fxk.getCertificate(container.id),
      window.fxk.cred.containerGet(container.id),
    ]).then(([c, l]) => {
      setCert(c || '')
      setOrigCert(c || '')
      const e = l?.entry
      setEnterprise(e?.enterpriseAccount || '')
      setOrigEnterprise(e?.enterpriseAccount || '')
      setEnterpriseName(e?.enterprise || '')
      setOrigEnterpriseName(e?.enterprise || '')
      setUsername(e?.username || '')
      setOrigUsername(e?.username || '')
      setPassword(e?.password || '')
      setOrigPassword(e?.password || '')
    }).catch(() => {})
  }, [container.id])

  useEffect(() => {
    const p = container.proxy || ''
    setProxy(p)
    setOrigProxy(p)
    const r = container.region || ''
    setRegion(r)
    setOrigRegion(r)
  }, [container.id, container.proxy, container.region])

  const submit = async () => {
    const u = username.trim()
    const acc = enterprise.trim()
    const entName = enterpriseName.trim()
    const certChanged = cert !== origCert
    const credChanged = u !== origUsername || password !== origPassword ||
      acc !== origEnterprise || entName !== origEnterpriseName
    const nextProxy = proxy.trim()
    const proxyChanged = nextProxy !== (origProxy || '').trim()
    const nextRegion = region.trim()
    const regionChanged = nextRegion !== (origRegion || '').trim()

    if (!certChanged && !credChanged && !proxyChanged && !regionChanged) {
      onToast('没有需要保存的修改')
      return
    }

    if (certChanged) {
      // 先校验账号信息，避免只存了一半
      if (credChanged && !u) {
        onToast('请填写个人账号（手机号/邮箱/用户名）后再保存')
        return
      }
      await window.fxk.setCertificate(container.id, cert)
      setOrigCert(cert)
    }

    if (credChanged) {
      // 企业账号/企业名称/密码任一项变化都要落盘；但主进程要求个人账号非空
      if (!u) {
        onToast('请填写个人账号（手机号/邮箱/用户名）后再保存')
        return
      }
      const saveFn = window.fxk.cred.containerSave as (p: {
        containerId: string
        enterpriseAccount?: string
        username: string
        password?: string
        enterprise?: string
      }) => Promise<{ ok?: boolean; error?: string }>
      const r = await saveFn({
        containerId: container.id,
        enterpriseAccount: acc,
        username: u,
        password,
        enterprise: entName,
      })
      if (!r?.ok) {
        onToast(r?.error || '保存失败')
        return
      }
      setOrigEnterprise(acc)
      setOrigEnterpriseName(entName)
      setOrigUsername(u)
      setOrigPassword(password)
    }

    if (proxyChanged) {
      // 传空字符串即清除容器代理，回退到系统代理
      const r = await window.fxk.setContainerProxy(container.id, nextProxy)
      if (r && r.ok === false) {
        onToast(r.error || '代理保存失败')
        return
      }
      setProxy(nextProxy)
      setOrigProxy(nextProxy)
    }

    if (regionChanged) {
      const r = await window.fxk.setContainerRegion(container.id, nextRegion)
      if (r && r.ok === false) {
        onToast(r.error || '地区环境保存失败')
        return
      }
      setRegion(nextRegion)
      setOrigRegion(nextRegion)
    }

    onSaved()
    onToast('已保存')
    onClose()
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-card">
        <div className="modal-header">
          <h3>账号与证书 · {container.name}</h3>
          <button className="ico-btn sm" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="modal-body">
          <div className="form-row">
            <label>企业账号</label>
            <input className="field-input" value={enterprise} onChange={(e) => setEnterprise(e.target.value)} />
          </div>
          <div className="form-row">
            <label>企业名称</label>
            <input
              className="field-input"
              placeholder="登录后自动选择的企业名称（可选）"
              value={enterpriseName}
              onChange={(e) => setEnterpriseName(e.target.value)}
            />
          </div>
          <div className="form-row">
            <label>账号</label>
            <input className="field-input" value={username} onChange={(e) => setUsername(e.target.value)} />
          </div>
          <div className="form-row">
            <label>密码</label>
            <div className="setting-inline">
              <input
                className="field-input"
                type={showPwd ? 'text' : 'password'}
                autoComplete="off"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                className="ico-btn sm"
                style={{ flex: 'none' }}
                title={showPwd ? '隐藏密码' : '显示密码'}
                onClick={() => setShowPwd((v) => !v)}
              >
                {showPwd ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
              <button
                className="ico-btn sm"
                style={{ flex: 'none' }}
                title="复制密码"
                onClick={() => void copy(password, '密码')}
              >
                <Copy size={14} />
              </button>
            </div>
          </div>
          <div className="form-row">
            <label>容器独立代理（Proxy）</label>
            <div className="setting-inline">
              <input
                className="field-input"
                placeholder="留空跟随系统，例如 http://127.0.0.1:7890"
                value={proxy}
                onChange={(e) => setProxy(e.target.value)}
              />
              <button
                className="ico-btn sm"
                style={{ flex: 'none' }}
                title="清空代理（改为跟随系统）"
                onClick={() => setProxy('')}
              >
                <X size={14} />
              </button>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
              留空 = 跟随系统代理；支持 http:// 、socks5:// 、direct://（强制直连）。
            </div>
          </div>
          <div className="form-row">
            <label>容器地区环境（语言 / 时区 / 定位）</label>
            <RegionPillPicker value={region} onChange={setRegion} />
            <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
              {getRegionProfile(region)
                ? `${getRegionProfile(region)!.label} · ${getRegionProfile(region)!.locale} · ${getRegionProfile(region)!.timezone}（保存后立即生效）`
                : '标准容器：跟随本机系统语言与时区。'}
            </div>
          </div>
          <div className="form-row">
            <label>开发者证书</label>
            {showCert ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <textarea
                  className="field-textarea"
                  rows={3}
                  value={cert}
                  onChange={(e) => setCert(e.target.value)}
                />
                <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                  <button className="btn sm" style={{ flex: '0 0 auto' }} onClick={() => setShowCert(false)}>
                    <EyeOff size={14} /> 收起
                  </button>
                  <button className="btn sm" style={{ flex: '0 0 auto' }} onClick={() => void copy(cert, '开发者证书')}>
                    <Copy size={14} /> 复制
                  </button>
                </div>
              </div>
            ) : (
              <div className="setting-inline">
                <input
                  className="field-input"
                  type="password"
                  readOnly
                  placeholder={cert ? '' : '（未设置开发者证书）'}
                  value={cert}
                />
                <button
                  className="ico-btn sm"
                  style={{ flex: 'none' }}
                  title="展开证书明文"
                  onClick={() => setShowCert(true)}
                >
                  <Eye size={14} />
                </button>
                <button
                  className="ico-btn sm"
                  style={{ flex: 'none' }}
                  title="复制证书"
                  onClick={() => void copy(cert, '开发者证书')}
                >
                  <Copy size={14} />
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="modal-footer">
          <button
            className="btn danger"
            style={{ marginRight: 'auto' }}
            onClick={async () => {
              await window.fxk.cred.containerClear(container.id)
              // 同步清掉证书与全部本地表单态，避免再点保存把旧证书写回去
              await window.fxk.setCertificate(container.id, '')
              setCert('')
              setOrigCert('')
              setEnterprise('')
              setOrigEnterprise('')
              setEnterpriseName('')
              setOrigEnterpriseName('')
              setUsername('')
              setOrigUsername('')
              setPassword('')
              setOrigPassword('')
              setShowPwd(false)
              setShowCert(false)
              onSaved()
              onToast('已清除')
              onClose()
            }}
          >
            清除
          </button>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={() => void submit()}>保存</button>
        </div>
      </div>
    </div>
  )
}

export const FavEditModal: React.FC<{
  fav: FavItem
  favorites: FavSnapshot
  onClose: () => void
  onChanged: () => void
}> = ({ fav, favorites, onClose, onChanged }) => {
  const [title, setTitle] = useState(fav.title || '')
  // 目录被删除后 fav.folderId 会指向不存在的目录：兜底回收藏夹栏，避免下拉框空白
  const folderIds = new Set(['bar', 'other', ...(favorites.folders || []).map((f) => f.id)])
  const initialFolder = fav.folderId && folderIds.has(fav.folderId) ? fav.folderId : 'bar'
  const [folderId, setFolderId] = useState<string>(initialFolder)
  const selectedFolder = folderIds.has(folderId) ? folderId : 'bar'

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-card">
        <div className="modal-header">
          <h3>编辑收藏</h3>
          <button className="ico-btn sm" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="modal-body">
          <div className="form-row">
            <label>名称</label>
            <input className="field-input" value={title} autoFocus onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="form-row">
            <label>文件夹</label>
            <select className="field-select" value={selectedFolder} onChange={(e) => setFolderId(e.target.value)}>
              <option value="bar">收藏夹栏</option>
              <option value="other">其他收藏夹</option>
              {(favorites.folders || []).map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="modal-footer">
          <button
            className="btn danger"
            style={{ marginRight: 'auto' }}
            onClick={async () => {
              await window.fxk.fav.remove(fav.id)
              onChanged()
              onClose()
            }}
          >
            删除
          </button>
          <button className="btn" onClick={onClose}>取消</button>
          <button
            className="btn primary"
            onClick={async () => {
              await window.fxk.fav.update(fav.id, { title: title.trim() || fav.url, folderId: selectedFolder || 'bar' })
              onChanged()
              onClose()
            }}
          >
            保存
          </button>
        </div>
      </div>
    </div>
  )
}
