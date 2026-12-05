import React, { useEffect, useState } from 'react'
import {
  X,
  Sliders,
  Palette,
  FolderKanban,
  BatteryCharging,
  KeyRound,
  Puzzle,
  Trash2,
  Briefcase,
  Info,
  Plus,
  RotateCcw,
  FolderOpen,
  Route,
} from 'lucide-react'
import type {
  BrowserSettings,
  ContainerItem,
  GroupRule,
  TrashRecord,
  UserscriptItem,
  WorkspaceSnapshot,
} from '../../types/fxk'
import { GROUP_COLORS, THEME_PRESETS } from '../../constants/themes'
import { SearchEngineIcon } from '../SearchEngineIcon'
import {
  engineColorFor,
  engineHostOf,
  engineShortFor,
  getAllSearchEngines,
  normalizeSearchTemplate,
} from '../../../shared/search-engines.js'

interface SettingsModalProps {
  settings: BrowserSettings
  activeContainerId?: string | null
  initialTab?: string | null
  onUpdate: (patch: Partial<BrowserSettings>) => Promise<BrowserSettings>
  onOpenCredentials: () => void
  onClose: () => void
  onToast: (msg: string) => void
  onRefreshState: () => void
}

type SectionId = 'general' | 'appearance' | 'groups' | 'routes' | 'power' | 'scripts' | 'workspaces' | 'trash' | 'about'

const VALID_SECTIONS: Set<SectionId> = new Set([
  'general',
  'appearance',
  'groups',
  'routes',
  'power',
  'scripts',
  'workspaces',
  'trash',
  'about',
])

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  activeContainerId,
  initialTab,
  onUpdate,
  onOpenCredentials,
  onClose,
  onToast,
  onRefreshState,
}) => {
  const [tab, setTab] = useState<SectionId>(() =>
    initialTab && VALID_SECTIONS.has(initialTab as SectionId) ? (initialTab as SectionId) : 'general',
  )
  const [newEngineName, setNewEngineName] = useState('')
  const [newEngineUrl, setNewEngineUrl] = useState('')
  const [scripts, setScripts] = useState<UserscriptItem[]>([])
  const [catalog, setCatalog] = useState<Array<{ id: string; name: string; desc: string; url: string }>>([])
  const [scriptUrl, setScriptUrl] = useState('')
  const [trash, setTrash] = useState<TrashRecord[]>([])
  const [workspaces, setWorkspaces] = useState<WorkspaceSnapshot[]>([])
  const [wsName, setWsName] = useState('')
  const [sbKeepPlaying, setSbKeepPlaying] = useState(false)
  const [appInfo, setAppInfo] = useState<{ version: string; electron: string; chrome: string; userData: string } | null>(null)
  const [gwInfo, setGwInfo] = useState<{ port: number | null; token: string | null } | null>(null)
  const [memInfo, setMemInfo] = useState<{ totalMb?: number; views?: number } | null>(null)

  const [newRuleName, setNewRuleName] = useState('')
  const [newRuleColor, setNewRuleColor] = useState('#3b82f6')
  const [newRuleMatch, setNewRuleMatch] = useState('')
  const [shortcutDrafts, setShortcutDrafts] = useState<Record<string, { name: string; url: string }>>({})
  const [newReviveMatch, setNewReviveMatch] = useState('')
  const [newReviveUrl, setNewReviveUrl] = useState('')

  // F1 网址智能路由：目标容器下拉来自主进程实时容器列表（过滤临时容器）
  const [routeContainers, setRouteContainers] = useState<ContainerItem[]>([])
  const [newRoutePattern, setNewRoutePattern] = useState('')
  const [newRouteTarget, setNewRouteTarget] = useState('')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    if (tab === 'scripts') {
      void Promise.all([
        window.fxk.us.list().catch(() => []),
        window.fxk.us.info().catch(() => ({ catalog: [] })),
      ]).then(([l, info]) => {
        setScripts(l || [])
        setCatalog(info?.catalog || [])
      })
    } else if (tab === 'routes') {
      void window.fxk.state().then((s) => {
        const list = (s?.containers || []).filter((c) => !c.ephemeral)
        setRouteContainers(list)
        setNewRouteTarget((prev) => (prev && list.some((c) => c.id === prev) ? prev : list[0]?.id || ''))
      }).catch(() => {})
    } else if (tab === 'power') {
      void window.fxk.sidebarSettings().then((s) => setSbKeepPlaying(!!s?.keepPlaying)).catch(() => {})
    } else if (tab === 'trash') {
      void window.fxk.containerTrash().then((l) => setTrash(l || [])).catch(() => {})
    } else if (tab === 'workspaces') {
      void window.fxk.workspace.list().then((l) => setWorkspaces(l || [])).catch(() => {})
    } else if (tab === 'about') {
      void Promise.all([
        window.fxk.appInfo(),
        window.fxk.gatewayInfo(),
        window.fxk.memStats(),
      ]).then(([ai, gi, mi]) => {
        setAppInfo(ai)
        setGwInfo(gi)
        setMemInfo(mi)
      }).catch(() => {})
    }
  }, [tab])

  const navItems: Array<{ id: SectionId; label: string; icon: React.ReactNode }> = [
    { id: 'general', label: '常规', icon: <Sliders size={15} /> },
    { id: 'appearance', label: '外观', icon: <Palette size={15} /> },
    { id: 'groups', label: '分组规则', icon: <FolderKanban size={15} /> },
    { id: 'routes', label: '网址路由', icon: <Route size={15} /> },
    { id: 'power', label: '保活与性能', icon: <BatteryCharging size={15} /> },
    { id: 'scripts', label: '用户脚本', icon: <Puzzle size={15} /> },
    { id: 'workspaces', label: '工作区', icon: <Briefcase size={15} /> },
    { id: 'trash', label: '最近删除', icon: <Trash2 size={15} /> },
    { id: 'about', label: '关于', icon: <Info size={15} /> },
  ]

  const groupRules: GroupRule[] = Array.isArray(settings.groupRules) ? settings.groupRules : []
  const reviveMap = Array.isArray(settings.reviveMap) ? settings.reviveMap : []
  const containerRoutes = Array.isArray(settings.containerRoutes) ? settings.containerRoutes : []

  const routeTargetName = (containerId: string) => {
    const hit = routeContainers.find((c) => c.id === containerId)
    return hit?.name || containerId
  }
  const routeTargetColor = (containerId: string) => {
    const hit = routeContainers.find((c) => c.id === containerId)
    return hit?.color || '#3b82f6'
  }

  const addContainerRoute = async () => {
    const pattern = newRoutePattern.trim()
    const containerId = newRouteTarget
    if (!pattern || !containerId) {
      onToast(pattern ? '请选择目标容器' : '请填写网址片段')
      return
    }
    const next = [...containerRoutes, { id: `cr_${Date.now()}`, pattern, containerId, enabled: true }]
    await onUpdate({ containerRoutes: next })
    setNewRoutePattern('')
    onToast('已添加网址路由')
  }

  const removeContainerRoute = async (id: string) => {
    await onUpdate({ containerRoutes: containerRoutes.filter((r) => r.id !== id) })
  }

  const toggleContainerRoute = async (id: string) => {
    const next = containerRoutes.map((r) =>
      r.id === id ? { ...r, enabled: r.enabled === false ? true : false } : r,
    )
    await onUpdate({ containerRoutes: next })
  }

  const addGroupRule = async () => {
    const name = newRuleName.trim()
    const matches = newRuleMatch.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean)
    if (!name || !matches.length) return
    const next: GroupRule[] = [...groupRules, { id: `gr_${Date.now()}`, name, color: newRuleColor, rules: matches }]
    await onUpdate({ groupRules: next })
    setNewRuleName('')
    setNewRuleMatch('')
    onToast('已添加分组规则')
  }

  const removeGroupRule = async (id: string) => {
    await onUpdate({ groupRules: groupRules.filter((r) => r.id !== id) })
  }

  const addRuleShortcut = async (ruleId: string) => {
    const draft = shortcutDrafts[ruleId] || { name: '', url: '' }
    let url = draft.url.trim()
    if (!url) return
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`
    const name = draft.name.trim()
    const next = groupRules.map((r) =>
      r.id === ruleId
        ? { ...r, shortcuts: [...(r.shortcuts || []), { name, url }] }
        : r,
    )
    await onUpdate({ groupRules: next })
    setShortcutDrafts((prev) => ({ ...prev, [ruleId]: { name: '', url: '' } }))
    onToast('已添加快捷网址')
  }

  const removeRuleShortcut = async (ruleId: string, idx: number) => {
    const next = groupRules.map((r) =>
      r.id === ruleId
        ? { ...r, shortcuts: (r.shortcuts || []).filter((_, i) => i !== idx) }
        : r,
    )
    await onUpdate({ groupRules: next })
  }

  const addReviveRow = async () => {
    const match = newReviveMatch.trim()
    const url = newReviveUrl.trim()
    if (!match || !url) return
    await onUpdate({ reviveMap: [...reviveMap, { match, url }] })
    setNewReviveMatch('')
    setNewReviveUrl('')
  }

  const removeReviveRow = async (idx: number) => {
    await onUpdate({ reviveMap: reviveMap.filter((_, i) => i !== idx) })
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-card wide">
        <div className="modal-header">
          <h3>设置</h3>
          <button className="ico-btn sm" onClick={onClose}><X size={16} /></button>
        </div>

        <div className="settings-layout">
          <nav className="settings-nav">
            {navItems.map((it) => (
              <button
                key={it.id}
                className={`settings-nav-item${tab === it.id ? ' active' : ''}`}
                onClick={() => setTab(it.id)}
              >
                {it.icon}
                <span>{it.label}</span>
              </button>
            ))}
          </nav>

          <div className="settings-content">
            {tab === 'general' && (
              <>
                <div className="setting-section">
                  <h4>搜索与交互</h4>
                  <div className="setting-item">
                    <div className="setting-item-info">
                      <div className="setting-item-title">默认搜索引擎</div>
                      <div className="setting-item-desc">地址栏与起始页左侧图标均可一键快速切换，默认 Bing（失败自动降级百度）</div>
                    </div>
                    <select
                      className="field-select"
                      style={{ width: 168 }}
                      value={settings.searchEngine || 'bing'}
                      onChange={(e) => void onUpdate({ searchEngine: e.target.value })}
                    >
                      {getAllSearchEngines(settings.customSearchEngines).map((eng) => (
                        <option key={eng.id} value={eng.id}>
                          {eng.label}{eng.custom ? '（自定义）' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                    <div className="setting-item-info">
                      <div className="setting-item-title">自定义搜索引擎</div>
                      <div className="setting-item-desc">搜索地址中用 {'{q}'}（或 %s）代表搜索关键词，例如 https://juejin.cn/search?query={'{q}'}</div>
                    </div>
                    {(settings.customSearchEngines || []).length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {(settings.customSearchEngines || []).map((eng) => (
                          <div
                            key={eng.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              padding: '6px 10px',
                              borderRadius: 8,
                              background: 'var(--shell-bg-subtle)',
                              border: '1px solid var(--border)',
                            }}
                          >
                            <SearchEngineIcon
                              engine={{
                                ...eng,
                                short: eng.short || engineShortFor(eng.label),
                                color: eng.color || engineColorFor(eng.label),
                              }}
                              size={18}
                            />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 12.5, fontWeight: 500 }}>{eng.label}</div>
                              <div style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {engineHostOf(eng.urlTemplate) ? `${eng.urlTemplate}` : eng.urlTemplate}
                              </div>
                            </div>
                            <button
                              className="ico-btn sm"
                              title="删除"
                              onClick={() => {
                                const nextList = (settings.customSearchEngines || []).filter((x) => x.id !== eng.id)
                                const nextActive = settings.searchEngine === eng.id ? 'bing' : settings.searchEngine
                                void onUpdate({ customSearchEngines: nextList, searchEngine: nextActive })
                                onToast(`已删除「${eng.label}」`)
                              }}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="field-input"
                        style={{ width: 140, flex: 'none' }}
                        placeholder="名称（如 掘金）"
                        value={newEngineName}
                        onChange={(e) => setNewEngineName(e.target.value)}
                      />
                      <input
                        className="field-input"
                        style={{ flex: 1 }}
                        placeholder="搜索地址模板，如 https://.../search?q={q}"
                        value={newEngineUrl}
                        onChange={(e) => setNewEngineUrl(e.target.value)}
                      />
                      <button
                        className="btn primary sm"
                        onClick={() => {
                          const label = newEngineName.trim()
                          const tpl = normalizeSearchTemplate(newEngineUrl)
                          if (!label) { onToast('请填写引擎名称'); return }
                          if (!tpl) { onToast('请填写有效的 http/https 搜索地址'); return }
                          const item = {
                            id: `custom_${Date.now().toString(36)}`,
                            label: label.slice(0, 32),
                            short: engineShortFor(label),
                            color: engineColorFor(label),
                            urlTemplate: tpl,
                            builtin: false,
                            custom: true,
                          }
                          const nextList = [...(settings.customSearchEngines || []), item]
                          void onUpdate({ customSearchEngines: nextList, searchEngine: item.id })
                          setNewEngineName('')
                          setNewEngineUrl('')
                          onToast(`已添加并切换到「${item.label}」`)
                        }}
                      >
                        <Plus size={13} />
                        <span>添加</span>
                      </button>
                    </div>
                  </div>

                  <div className="setting-item">
                    <div className="setting-item-title">编辑器 ⌘F</div>
                    <select
                      className="field-select"
                      style={{ width: 132 }}
                      value={settings.editorFind || 'editor'}
                      onChange={(e) => void onUpdate({ editorFind: e.target.value })}
                    >
                      <option value="editor">编辑器内搜索</option>
                      <option value="app">应用查找栏</option>
                    </select>
                  </div>
                </div>

                <div className="setting-section">
                  <h4>密码与登录</h4>
                  <div className="setting-item">
                    <div className="setting-item-title">记住密码</div>
                    <button
                      className={`switch${settings.rememberPasswords !== false ? ' on' : ''}`}
                      onClick={() => void onUpdate({ rememberPasswords: settings.rememberPasswords === false })}
                    />
                  </div>
                  <div className="setting-item">
                    <div className="setting-item-title">掉线自动登录</div>
                    <button
                      className={`switch${settings.autoLogin !== false ? ' on' : ''}`}
                      onClick={() => void onUpdate({ autoLogin: settings.autoLogin === false })}
                    />
                  </div>
                  <div className="setting-item">
                    <div className="setting-item-title">账号框建议</div>
                    <button
                      className={`switch${settings.loginSuggest !== false ? ' on' : ''}`}
                      onClick={() => void onUpdate({ loginSuggest: settings.loginSuggest === false })}
                    />
                  </div>
                  <div className="setting-item">
                    <div className="setting-item-info">
                      <div className="setting-item-title">Google 登录页使用 Firefox 身份</div>
                      <div className="setting-item-desc">
                        仅对主窗口内嵌标签页的 accounts.google.com 生效（独立窗口不适用）；其余站点保持引擎原身份，登录跳转后首跳保留身份。
                      </div>
                    </div>
                    <button
                      className={`switch${settings.googleAuthFirefoxUa !== false ? ' on' : ''}`}
                      onClick={() => void onUpdate({ googleAuthFirefoxUa: settings.googleAuthFirefoxUa === false })}
                    />
                  </div>
                  <div className="setting-item">
                    <div className="setting-item-title">已保存密码</div>
                    <button className="btn sm" onClick={onOpenCredentials}>
                      <KeyRound size={14} /> 管理
                    </button>
                  </div>
                </div>

                <div className="setting-section">
                  <h4>数据与文件</h4>
                  <div className="setting-item">
                    <div className="setting-item-title">收藏夹归属</div>
                    <select
                      className="field-select"
                      style={{ width: 132 }}
                      value={settings.scope?.favorites || 'container'}
                      onChange={(e) => void onUpdate({ scope: { ...(settings.scope || {}), favorites: e.target.value as 'container' | 'global' } })}
                    >
                      <option value="container">按容器</option>
                      <option value="global">全局</option>
                    </select>
                  </div>
                  <div className="setting-item">
                    <div className="setting-item-title">历史归属</div>
                    <select
                      className="field-select"
                      style={{ width: 132 }}
                      value={settings.scope?.history || 'container'}
                      onChange={(e) => void onUpdate({ scope: { ...(settings.scope || {}), history: e.target.value as 'container' | 'global' } })}
                    >
                      <option value="container">按容器</option>
                      <option value="global">全局</option>
                    </select>
                  </div>
                  <div className="setting-item">
                    <div className="setting-item-title">下载归属</div>
                    <select
                      className="field-select"
                      style={{ width: 132 }}
                      value={settings.scope?.downloads || 'global'}
                      onChange={(e) => void onUpdate({ scope: { ...(settings.scope || {}), downloads: e.target.value as 'container' | 'global' } })}
                    >
                      <option value="global">全局</option>
                      <option value="container">按容器</option>
                    </select>
                  </div>
                  <div className="setting-item">
                    <div className="setting-item-title">收藏夹备份</div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        className="btn sm"
                        onClick={async () => {
                          const r = await window.fxk.fav.importHtml(activeContainerId)
                          if (r?.ok) onToast(`已导入 ${r.count || 0} 条`)
                        }}
                      >
                        导入
                      </button>
                      <button
                        className="btn sm"
                        onClick={async () => {
                          const r = await window.fxk.fav.exportHtml(activeContainerId)
                          if (r?.ok) onToast('已导出')
                        }}
                      >
                        导出
                      </button>
                    </div>
                  </div>
                  <div className="setting-item">
                    <div className="setting-item-title">下载目录</div>
                    <button className="btn sm" onClick={() => void window.fxk.openDownloadsDir()}>
                      <FolderOpen size={14} /> 打开
                    </button>
                  </div>
                </div>
              </>
            )}

            {tab === 'appearance' && (
              <div className="setting-section">
                <h4>外观</h4>
                <div className="setting-item">
                  <div className="setting-item-title">颜色模式</div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      className={`btn sm${settings.themeMode !== 'dark' ? ' primary' : ''}`}
                      onClick={() => void onUpdate({ themeMode: 'light' })}
                    >
                      浅色
                    </button>
                    <button
                      className={`btn sm${settings.themeMode === 'dark' ? ' primary' : ''}`}
                      onClick={() => void onUpdate({ themeMode: 'dark' })}
                    >
                      深色
                    </button>
                  </div>
                </div>

                <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                  <div className="setting-item-title">主题色</div>
                  <div className="theme-swatches" style={{ padding: '6px 0 2px' }}>
                    {THEME_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        className={`swatch-btn${(settings.themeAccent || 'edge') === p.id ? ' active' : ''}`}
                        style={{ background: p.swatch }}
                        title={p.name}
                        onClick={() => void onUpdate({ themeAccent: p.id })}
                      />
                    ))}
                  </div>
                </div>

                <div className="setting-item">
                  <div className="setting-item-title">收藏栏</div>
                  <button
                    className={`switch${settings.showFavBar !== false ? ' on' : ''}`}
                    onClick={() => void onUpdate({ showFavBar: settings.showFavBar === false })}
                  />
                </div>

                <div className="setting-item">
                  <div className="setting-item-title">移除标题未读数字</div>
                  <button
                    className={`switch${settings.stripTitleBadge !== false ? ' on' : ''}`}
                    onClick={() => void onUpdate({ stripTitleBadge: settings.stripTitleBadge === false })}
                  />
                </div>

                <div className="setting-item">
                  <div className="setting-item-title">点击波纹</div>
                  <button
                    className={`switch${settings.clickRipple !== false ? ' on' : ''}`}
                    onClick={() => void onUpdate({ clickRipple: settings.clickRipple === false })}
                  />
                </div>
              </div>
            )}

            {tab === 'groups' && (
              <div className="setting-section">
                <h4>分组规则</h4>
                <div className="setting-item">
                  <div className="setting-item-title">分组模式</div>
                  <select
                    className="field-select"
                    style={{ width: 132 }}
                    value={settings.groupMode || 'auto'}
                    onChange={(e) => void onUpdate({ groupMode: e.target.value as 'auto' | 'manual' })}
                  >
                    <option value="auto">按规则自动</option>
                    <option value="manual">仅手动</option>
                  </select>
                </div>

                <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                  <div className="setting-inline" style={{ display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'flex-start' }}>
                    <input
                      className="field-input"
                      style={{ flex: '0 0 120px', minWidth: 0 }}
                      placeholder="分组名"
                      value={newRuleName}
                      onChange={(e) => setNewRuleName(e.target.value)}
                    />
                    <select
                      className="field-select"
                      style={{ flex: '0 0 76px' }}
                      value={newRuleColor}
                      onChange={(e) => setNewRuleColor(e.target.value)}
                    >
                      {GROUP_COLORS.map((c) => <option key={c.value} value={c.value}>{c.name}</option>)}
                    </select>
                    <input
                      className="field-input"
                      style={{ flex: '1 1 160px', minWidth: 0 }}
                      placeholder="网址片段（逗号分隔）"
                      value={newRuleMatch}
                      onChange={(e) => setNewRuleMatch(e.target.value)}
                    />
                    <button
                      className="btn primary sm"
                      style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}
                      onClick={() => void addGroupRule()}
                    >添加</button>
                  </div>
                </div>

                {groupRules.map((r) => {
                  const pats = r.rules || r.patterns || []
                  const scs = Array.isArray(r.shortcuts) ? r.shortcuts : []
                  const draft = shortcutDrafts[r.id] || { name: '', url: '' }
                  return (
                    <div key={r.id} className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 10 }}>
                        <div className="setting-item-info" style={{ flex: '1 1 auto', minWidth: 0 }}>
                          <div className="setting-item-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ width: 8, height: 8, borderRadius: '50%', background: r.color || '#3b82f6' }} />
                            <span>{r.name}</span>
                          </div>
                          <div className="setting-item-desc">{pats.join(' , ')}</div>
                        </div>
                        <button
                          className="btn sm danger"
                          style={{ flex: '0 0 auto', whiteSpace: 'nowrap', alignSelf: 'center' }}
                          onClick={() => void removeGroupRule(r.id)}
                        >删除</button>
                      </div>

                      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 500 }}>
                          快捷网址（点分组头 + 时弹出）
                        </div>
                        {scs.map((s, idx) => (
                          <div key={`${s.url}-${idx}`} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                            <span style={{ fontWeight: 500, minWidth: 72, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {s.name || '未命名'}
                            </span>
                            <span style={{ flex: 1, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {s.url}
                            </span>
                            <button
                              className="ico-btn sm"
                              style={{ flex: 'none', alignSelf: 'center' }}
                              title="删除快捷网址"
                              onClick={() => void removeRuleShortcut(r.id, idx)}
                            >
                              <X size={13} />
                            </button>
                          </div>
                        ))}
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'flex-start' }}>
                          <input
                            className="field-input"
                            style={{ flex: '0 0 116px', minWidth: 0 }}
                            placeholder="名称（可选）"
                            value={draft.name}
                            onChange={(e) => setShortcutDrafts((prev) => ({ ...prev, [r.id]: { ...draft, name: e.target.value } }))}
                          />
                          <input
                            className="field-input"
                            style={{ flex: '1 1 140px', minWidth: 0 }}
                            placeholder="https:// 快捷网址"
                            value={draft.url}
                            onChange={(e) => setShortcutDrafts((prev) => ({ ...prev, [r.id]: { ...draft, url: e.target.value } }))}
                            onKeyDown={(e) => { if (e.key === 'Enter') void addRuleShortcut(r.id) }}
                          />
                          <button
                            className="btn sm"
                            style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}
                            onClick={() => void addRuleShortcut(r.id)}
                          >
                            <Plus size={13} /> 添加
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
                  <button
                    className="btn sm"
                    onClick={async () => {
                      await window.fxk.resetAutoGroup()
                      onRefreshState()
                      onToast('已按规则归组')
                    }}
                  >
                    立即重新归组
                  </button>
                </div>
              </div>
            )}

            {tab === 'routes' && (
              <>
                <div className="setting-section">
                  <h4>网址智能路由</h4>
                  <div className="setting-item" style={{ alignItems: 'flex-start' }}>
                    <div className="setting-item-info">
                      <div className="setting-item-title">命中网址片段就在目标容器打开</div>
                      <div className="setting-item-desc">
                        按列表顺序匹配，网址包含任一片段即自动跳到目标容器；临时容器不参与路由目标。
                      </div>
                    </div>
                  </div>

                  <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                    <div className="setting-inline">
                      <input
                        className="field-input"
                        style={{ flex: '1 1 160px', minWidth: 0 }}
                        placeholder="网址片段（逗号分隔，如 fxiaoke.com, github.com）"
                        value={newRoutePattern}
                        onChange={(e) => setNewRoutePattern(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') void addContainerRoute() }}
                      />
                      <select
                        className="field-select"
                        style={{ flex: '0 0 132px', maxWidth: 132 }}
                        value={newRouteTarget}
                        onChange={(e) => setNewRouteTarget(e.target.value)}
                      >
                        {routeContainers.length === 0 && <option value="">暂无容器</option>}
                        {routeContainers.map((c) => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </select>
                      <button
                        className="btn primary sm"
                        style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}
                        onClick={() => void addContainerRoute()}
                      >添加规则</button>
                    </div>
                  </div>

                  {containerRoutes.length === 0 ? (
                    <div className="pop-empty">暂无网址路由</div>
                  ) : (
                    containerRoutes.map((r) => (
                      <div key={r.id} className="setting-item">
                        <div className="setting-item-info" style={{ minWidth: 0 }}>
                          <div
                            className="setting-item-title"
                            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                          >
                            {r.pattern}
                          </div>
                          <div
                            className="setting-item-desc"
                            style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}
                          >
                            <span style={{ width: 7, height: 7, borderRadius: '50%', background: routeTargetColor(r.containerId), flex: 'none' }} />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              → {routeTargetName(r.containerId)}
                            </span>
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
                          <button
                            className={`switch${r.enabled !== false ? ' on' : ''}`}
                            title={r.enabled !== false ? '已启用' : '已停用'}
                            onClick={() => void toggleContainerRoute(r.id)}
                          />
                          <button
                            className="btn sm danger"
                            style={{ whiteSpace: 'nowrap' }}
                            onClick={() => void removeContainerRoute(r.id)}
                          >删除</button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}

            {tab === 'power' && (
              <>
                <div className="setting-section">
                  <h4>保活与内存</h4>
                  <div className="setting-item">
                    <div className="setting-item-title">保活策略</div>
                    <select
                      className="field-select"
                      style={{ width: 132 }}
                      value={settings.keepAlive || 'smart'}
                      onChange={(e) => void onUpdate({ keepAlive: e.target.value as 'smart' | 'all' | 'memory' })}
                    >
                      <option value="smart">智能保活</option>
                      <option value="all">全部保活</option>
                      <option value="memory">省内存</option>
                    </select>
                  </div>

                  <div className="setting-item">
                    <div className="setting-item-title">活动视图上限</div>
                    <input
                      type="number"
                      className="field-input"
                      style={{ width: 88 }}
                      min={2}
                      max={40}
                      value={settings.maxLiveViews ?? 6}
                      onChange={(e) => void onUpdate({ maxLiveViews: Math.max(2, Number(e.target.value) || 6) })}
                    />
                  </div>

                  <div className="setting-item">
                    <div className="setting-item-title">内存上限（GB）</div>
                    <input
                      type="number"
                      className="field-input"
                      style={{ width: 88 }}
                      min={1}
                      max={32}
                      value={settings.memCeilingGB ?? 3}
                      onChange={(e) => void onUpdate({ memCeilingGB: Math.max(1, Number(e.target.value) || 3) })}
                    />
                  </div>

                  <div className="setting-item">
                    <div className="setting-item-title">停放冻结（秒）</div>
                    <input
                      type="number"
                      className="field-input"
                      style={{ width: 88 }}
                      min={3}
                      max={600}
                      value={settings.parkFreezeSeconds ?? 120}
                      onChange={(e) => void onUpdate({ parkFreezeSeconds: Math.max(3, Number(e.target.value) || 120) })}
                    />
                  </div>

                  <div className="setting-item">
                    <div className="setting-item-title">闲置冻结（分钟）</div>
                    <input
                      type="number"
                      className="field-input"
                      style={{ width: 88 }}
                      min={1}
                      max={600}
                      value={settings.idleMinutes ?? 30}
                      onChange={(e) => void onUpdate({ idleMinutes: Math.max(1, Number(e.target.value) || 30) })}
                    />
                  </div>

                  <div className="setting-item">
                    <div className="setting-item-title">切后台暂停音视频</div>
                    <button
                      className={`switch${settings.mediaPauseOnHide !== false ? ' on' : ''}`}
                      onClick={() => void onUpdate({ mediaPauseOnHide: settings.mediaPauseOnHide === false })}
                    />
                  </div>

                  <div className="setting-item">
                    <div className="setting-item-title">右侧栏收起继续播放</div>
                    <button
                      className={`switch${sbKeepPlaying ? ' on' : ''}`}
                      onClick={async () => {
                        const next = !sbKeepPlaying
                        setSbKeepPlaying(next)
                        await window.fxk.sidebarSettings({ keepPlaying: next })
                      }}
                    />
                  </div>
                </div>

                <div className="setting-section">
                  <h4>重载映射</h4>
                  <div className="setting-item">
                    <div className="setting-item-title">打开时同步套用</div>
                    <button
                      className={`switch${settings.reviveOnOpen !== false ? ' on' : ''}`}
                      onClick={() => void onUpdate({ reviveOnOpen: settings.reviveOnOpen === false })}
                    />
                  </div>
                  <div className="setting-item" style={{ gap: 6, justifyContent: 'flex-start', alignItems: 'center' }}>
                    <input
                      className="field-input"
                      style={{ flex: '1 1 120px', minWidth: 0 }}
                      placeholder="匹配片段"
                      value={newReviveMatch}
                      onChange={(e) => setNewReviveMatch(e.target.value)}
                    />
                    <input
                      className="field-input"
                      style={{ flex: '1 1 160px', minWidth: 0 }}
                      placeholder="目标网址"
                      value={newReviveUrl}
                      onChange={(e) => setNewReviveUrl(e.target.value)}
                    />
                    <button
                      className="btn primary sm"
                      style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}
                      onClick={() => void addReviveRow()}
                    >添加</button>
                  </div>
                  {reviveMap.map((m, idx) => (
                    <div key={`${m.match}-${idx}`} className="setting-item">
                      <div className="setting-item-info">
                        <div className="setting-item-title">{m.match}</div>
                        <div className="setting-item-desc">{m.url}</div>
                      </div>
                      <button className="btn sm danger" onClick={() => void removeReviveRow(idx)}>删除</button>
                    </div>
                  ))}
                </div>
              </>
            )}

            {tab === 'scripts' && (
              <div className="setting-section">
                <h4>用户脚本</h4>
                <div style={{ display: 'flex', gap: 6, marginBottom: 10, alignItems: 'center', justifyContent: 'flex-start' }}>
                  <input
                    className="field-input"
                    style={{ flex: '1 1 auto', minWidth: 0 }}
                    placeholder="脚本链接 (.user.js)"
                    value={scriptUrl}
                    onChange={(e) => setScriptUrl(e.target.value)}
                  />
                  <button
                    className="btn primary"
                    style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}
                    onClick={async () => {
                      if (!scriptUrl.trim()) return
                      const r = await window.fxk.us.installUrl({ url: scriptUrl.trim() })
                      if (r?.ok) {
                        setScriptUrl('')
                        setScripts(await window.fxk.us.list())
                        onToast('已安装')
                      } else {
                        onToast(r?.error || '安装失败')
                      }
                    }}
                  >
                    安装
                  </button>
                  <button
                    className="btn"
                    style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}
                    onClick={async () => {
                      const r = await window.fxk.us.installFile()
                      if (r?.ok) {
                        setScripts(await window.fxk.us.list())
                        onToast('已导入')
                      }
                    }}
                  >
                    导入
                  </button>
                </div>

                {scripts.length === 0 ? (
                  <div className="pop-empty">暂无脚本</div>
                ) : (
                  scripts.map((s) => (
                    <div key={s.id} className="setting-item">
                      <div className="setting-item-info">
                        <div className="setting-item-title">{s.name} {s.version ? `v${s.version}` : ''}</div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <button
                          className={`switch${s.enabled ? ' on' : ''}`}
                          onClick={async () => {
                            await window.fxk.us.toggle(s.id, !s.enabled)
                            setScripts(await window.fxk.us.list())
                          }}
                        />
                        <button
                          className="btn sm danger"
                          onClick={async () => {
                            await window.fxk.us.remove(s.id)
                            setScripts(await window.fxk.us.list())
                          }}
                        >
                          移除
                        </button>
                      </div>
                    </div>
                  ))
                )}

                {catalog.length > 0 && (
                  <>
                    <h4 style={{ marginTop: 14 }}>推荐脚本</h4>
                    {catalog.map((c) => (
                      <div key={c.id} className="setting-item">
                        <div className="setting-item-info">
                          <div className="setting-item-title">{c.name}</div>
                        </div>
                        <button
                          className="btn sm"
                          onClick={async () => {
                            const r = await window.fxk.us.installUrl({ url: c.url })
                            if (r?.ok) {
                              setScripts(await window.fxk.us.list())
                              onToast(`已安装 ${c.name}`)
                            } else {
                              onToast(r?.error || '安装失败')
                            }
                          }}
                        >
                          安装
                        </button>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}

            {tab === 'workspaces' && (
              <div className="setting-section">
                <h4>工作区</h4>
                <div style={{ display: 'flex', gap: 6, marginBottom: 10, alignItems: 'center', justifyContent: 'flex-start' }}>
                  <input
                    className="field-input"
                    style={{ flex: '1 1 auto', minWidth: 0 }}
                    placeholder="工作区名称"
                    value={wsName}
                    onChange={(e) => setWsName(e.target.value)}
                  />
                  <button
                    className="btn primary"
                    style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}
                    onClick={async () => {
                      const name = wsName.trim() || `快照 ${new Date().toLocaleTimeString()}`
                      await window.fxk.workspace.save(name)
                      setWsName('')
                      setWorkspaces(await window.fxk.workspace.list())
                      onToast('已保存')
                    }}
                  >
                    <Plus size={14} /> 保存
                  </button>
                </div>
                {workspaces.length === 0 ? (
                  <div className="pop-empty">暂无快照</div>
                ) : (
                  workspaces.map((ws) => (
                    <div key={ws.id} className="setting-item">
                      <div className="setting-item-title">{ws.name}</div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          className="btn sm primary"
                          onClick={async () => {
                            await window.fxk.workspace.apply(ws.id)
                            onRefreshState()
                            onToast(`已切换：${ws.name}`)
                          }}
                        >
                          切换
                        </button>
                        <button
                          className="btn sm danger"
                          onClick={async () => {
                            await window.fxk.workspace.remove(ws.id)
                            setWorkspaces(await window.fxk.workspace.list())
                          }}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {tab === 'trash' && (
              <div className="setting-section">
                <h4>最近删除</h4>
                {trash.length === 0 ? (
                  <div className="pop-empty">暂无记录</div>
                ) : (
                  trash.map((rec) => {
                    const ts = rec.at || rec.deletedAt
                    return (
                      <div key={rec.file} className="setting-item">
                        <div className="setting-item-info">
                          <div className="setting-item-title">{rec.name}</div>
                          {ts && <div className="setting-item-desc">{new Date(ts).toLocaleString()}</div>}
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            className="btn sm primary"
                            onClick={async () => {
                              await window.fxk.restoreContainer(rec.file)
                              setTrash(await window.fxk.containerTrash())
                              onRefreshState()
                              onToast(`已恢复：${rec.name}`)
                            }}
                          >
                            <RotateCcw size={13} /> 恢复
                          </button>
                          <button
                            className="btn sm danger"
                            onClick={async () => {
                              const r = await window.fxk.purgeContainer(rec.file)
                              if (r?.ok === false) onToast('移除失败')
                              else setTrash(await window.fxk.containerTrash())
                            }}
                          >
                            移除
                          </button>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            )}

            {tab === 'about' && (
              <div className="setting-section">
                <h4>关于与网关</h4>
                <div className="setting-item">
                  <div className="setting-item-title">Strata</div>
                  <div className="setting-item-desc">
                    v{appInfo?.version || '—'} · Electron {appInfo?.electron || '—'}
                  </div>
                </div>
                <div className="setting-item">
                  <div className="setting-item-title">本地网关</div>
                  <div className="setting-item-desc">{gwInfo?.port ? `:${gwInfo.port}` : '未启动'}</div>
                </div>
                <div className="setting-item">
                  <div className="setting-item-title">内存占用</div>
                  <div className="setting-item-desc">
                    {memInfo?.totalMb ? `${memInfo.totalMb} MB · ${memInfo.views || 0} 视图` : '—'}
                  </div>
                </div>
                <div className="setting-item">
                  <div className="setting-item-title">Agent 后台静默</div>
                  <button
                    className={`switch${settings.silentAgent !== false ? ' on' : ''}`}
                    onClick={() => void onUpdate({ silentAgent: settings.silentAgent === false })}
                  />
                </div>
                <div className="setting-item">
                  <div className="setting-item-title">Agent 页签预热</div>
                  <button
                    className={`switch${settings.warmTabs !== false ? ' on' : ''}`}
                    onClick={() => void onUpdate({ warmTabs: settings.warmTabs === false })}
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn primary" onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  )
}
