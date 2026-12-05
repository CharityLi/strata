import React, { useCallback, useMemo, useRef } from 'react'
import { useBrowserStore } from './store/useBrowserStore'
import { TopBar } from './components/TopBar'
import { AddressBar } from './components/AddressBar'
import { FavoritesBar } from './components/FavoritesBar'
import { Sidebar } from './components/Sidebar'
import { ViewportHost } from './components/ViewportHost'
import { SettingsModal } from './components/Modals/SettingsModal'
import { HistoryModal } from './components/Modals/HistoryModal'
import { PaletteModal } from './components/Modals/PaletteModal'
import { CredentialsModal } from './components/Modals/CredentialsModal'
import { NewContainerModal, ContainerAuthModal, FavEditModal, PromptModal } from './components/Modals/SimpleModals'
import { AgentDrawerModal } from './components/Modals/AgentDrawerModal'
import { containerColorOf } from './constants/themes'
import { getAllSearchEngines, resolveSearchEngine } from '../shared/search-engines.js'

export const App: React.FC = () => {
  const store = useBrowserStore()
  const activeColor = containerColorOf(store.activeContainer)
  const allSearchEngines = useMemo(
    () => getAllSearchEngines(store.settings.customSearchEngines),
    [store.settings.customSearchEngines],
  )
  const activeSearchEngine = useMemo(
    () => resolveSearchEngine(store.settings.searchEngine, store.settings.customSearchEngines),
    [store.settings.searchEngine, store.settings.customSearchEngines],
  )

  const omniSeqRef = useRef(0)
  const omniOpenRef = useRef(false)
  const omniPopoverActiveRef = useRef(false)
  const omniSuggestionsRef = useRef<Array<{ title: string; url: string; kind: string }>>([])
  const omniIndexRef = useRef(0)

  const handleCloseOmniSuggest = useCallback(() => {
    omniSeqRef.current += 1
    omniOpenRef.current = false
    omniIndexRef.current = 0
    omniSuggestionsRef.current = []
    if (omniPopoverActiveRef.current || store.openPopoverKind === 'omni') {
      omniPopoverActiveRef.current = false
      window.fxk.popover.close('omni-blur')
    }
  }, [store.openPopoverKind])

  const handleOpenOmniSuggest = useCallback(async (anchor: HTMLElement | null, query: string) => {
    const seq = ++omniSeqRef.current
    omniOpenRef.current = true
    omniIndexRef.current = 0

    const q = query.toLowerCase()
    const favHits = (store.favorites.items || [])
      .filter((f) => `${f.title} ${f.url}`.toLowerCase().includes(q))
      .slice(0, 5)
      .map((f) => ({ title: f.title || f.url, url: f.url, kind: 'fav' }))

    let histHits: Array<{ title: string; url: string; kind: string }> = []
    try {
      const h = await window.fxk.history.list({ query, limit: 6, containerId: store.activeContainer?.id })
      histHits = (h?.items || []).map((x) => ({ title: x.title || x.url, url: x.url, kind: 'history' }))
    } catch {}

    // 若查询期间用户已回车 / 按 Esc / 失焦，丢弃过期的异步结果，杜绝联想弹层滞后回弹
    if (seq !== omniSeqRef.current || !omniOpenRef.current) return

    const seen = new Set<string>()
    const merged = [...favHits, ...histHits].filter((x) => {
      if (seen.has(x.url)) return false
      seen.add(x.url)
      return true
    }).slice(0, 8)
    omniSuggestionsRef.current = merged

    const r = anchor?.getBoundingClientRect()
    // rect 模式下 Electron 已把 WebContentsView 原点移到地址栏正下方，
    // 所以这里只给卡片留 8px 阴影外边距，绝不能再把 anchor 坐标传进视图内部（否则双重偏移）。
    const bounds = r
      ? {
          x: Math.max(4, Math.round(r.left - 8)),
          y: Math.round(r.bottom + 2),
          width: Math.round(r.width + 16),
          height: Math.min(368, 66 + merged.length * 46),
        }
      : undefined

    omniPopoverActiveRef.current = true
    void store.openPopover(
      'omni',
      anchor,
      { query, suggestions: merged, activeIndex: 0, engineLabel: activeSearchEngine.label },
      { focus: false, mode: 'rect', bounds },
    )
  }, [store, activeSearchEngine.label])

  const handleOmniMove = useCallback((delta: number) => {
    if (!omniOpenRef.current) return
    const total = 1 + omniSuggestionsRef.current.length
    if (total <= 1) return
    omniIndexRef.current = (omniIndexRef.current + delta + total) % total
    window.fxk.popover.update({ data: { activeIndex: omniIndexRef.current } })
  }, [])

  const handleOmniSubmit = useCallback((raw: string) => {
    const picked = omniOpenRef.current && omniIndexRef.current > 0
      ? omniSuggestionsRef.current[omniIndexRef.current - 1]?.url
      : null
    handleCloseOmniSuggest()
    void store.navigateInput(picked || raw)
  }, [handleCloseOmniSuggest, store])

  return (
    <div
      className="app-shell"
      style={{ '--ccolor': activeColor } as React.CSSProperties}
      onMouseDownCapture={() => window.fxk.sidebarCollapse()}
    >
      <TopBar
        containers={store.state.containers}
        activeId={store.activeContainer?.id || null}
        detached={store.state.detached || []}
        agentContainers={store.agentContainers}
        gatewayOnline={store.gatewayOnline}
        sidebarVisible={store.sidebarVisible}
        onShowSidebar={() => store.setSidebarVisible(true)}
        onOpenNewContainerPopover={(anchor) => void store.openPopover('new-container', anchor, undefined, { focus: true })}
        onOpenPalette={() => void store.openModal('palette')}
        onOpenTheme={(anchor) => void store.openPopover('theme', anchor)}
        onOpenContainerAuth={(c) => void store.openModal('container-auth', { container: c })}
        onOpenAgentDrawer={() => void store.openModal('agent-drawer')}
        onToast={store.showToast}
        onRefresh={store.refreshState}
      />

      <AddressBar
        activeContainer={store.activeContainer}
        activeTab={store.activeTab}
        activeEngine={activeSearchEngine}
        navState={store.navState}
        pendingNav={store.pendingNav}
        isTabLoading={!!(store.activeTab && store.loadingTabs.has(store.activeTab.id))}
        favorites={store.favorites}
        downloads={store.downloads}
        sidebarVisible={store.sidebarVisible}
        splitActive={!!store.splitTab}
        omniRef={store.omniRef}
        dlBtnRef={store.dlBtnRef}
        dlPulseKey={store.dlPulseKey}
        onNavigate={handleOmniSubmit}
        onOmniMove={handleOmniMove}
        onOpenEnginePicker={(anchor) => void store.openPopover(
          'search-engine',
          anchor,
          { activeId: activeSearchEngine.id, engines: allSearchEngines },
          { focus: true, mode: 'full' },
        )}
        onToggleSidebar={() => store.setSidebarVisible((v) => !v)}
        onToggleSplit={store.toggleSplit}
        onOpenDownloads={(anchor) => void store.openPopover('downloads', anchor)}
        onOpenMoreMenu={(anchor) => void store.openPopover('more-menu', anchor)}
        onOpenFavEdit={(fav) => void store.openModal('fav-edit', { fav })}
        onRefreshFavs={() => void store.refreshFavs(store.activeContainer?.id)}
        onToast={store.showToast}
        onOpenOmniSuggest={(a, q) => void handleOpenOmniSuggest(a, q)}
        onCloseOmniSuggest={handleCloseOmniSuggest}
      />

      <div className="workspace-body">
        <Sidebar
          container={store.activeContainer}
          activeTabId={store.activeTab?.id || null}
          splitTabId={store.splitTabId}
          visible={store.sidebarVisible}
          rail={store.sidebarRail}
          width={store.sidebarWidth}
          stripTitleBadge={store.settings.stripTitleBadge !== false}
          groupRules={store.settings.groupRules || []}
          loadingTabs={store.loadingTabs}
          frozenTabs={store.frozenTabs}
          recycledTabs={store.recycledTabs}
          sleepSavedMB={store.sleepSavedMB}
          agentTabs={store.agentTabs}
          onToggleRail={() => store.setSidebarRail((v) => !v)}
          onWidthChange={store.setSidebarWidth}
          onCloseTab={(cid, tid) => void store.closeTabWithUndo(cid, tid)}
          onSetSplitTab={store.setSplitTabId}
          onOpenGroupShortcuts={(anchor, g, shortcuts) => void store.openPopover('group-shortcuts', anchor, {
            groupId: g.id,
            groupName: g.name,
            groupColor: g.color || '#3b82f6',
            shortcuts,
          })}
          onPrompt={(cfg) => void store.openPrompt(cfg)}
          onSleepAll={() => {
            void window.fxk.sleepAll().then((r) => {
              store.showToast(`已休眠 ${r.frozen} 个标签页`)
              void store.refreshPower()
            })
          }}
          onWakeAll={() => {
            void window.fxk.wakeAll().then((n) => {
              store.showToast(`已唤醒 ${n} 个标签页`)
              void store.refreshPower()
            })
          }}
          onRefresh={store.refreshState}
          onToast={store.showToast}
        />

        <main className="stage-col">
          <FavoritesBar
            visible={store.settings.showFavBar !== false}
            favorites={store.favorites}
            hostIcons={store.hostIcons}
            onNavigate={(url) => void store.navigateInput(url)}
            onOpenNewTab={(url) => void store.openUrlInNewTab(url)}
            onEditFav={(fav) => void store.openModal('fav-edit', { fav })}
            onOpenFavoritesPopover={(anchor) => void store.openPopover('favorites', anchor)}
            onRefreshFavs={() => void store.refreshFavs(store.activeContainer?.id)}
          />

          <ViewportHost
            containers={store.state.containers}
            activeContainer={store.activeContainer}
            activeTab={store.activeTab}
            splitTab={store.splitTab}
            splitRatio={store.splitRatio}
            onSplitRatioChange={store.setSplitRatio}
            createdViews={store.createdViews}
            freezeShots={store.freezeShots}
            passkeyBanner={store.passkeyBanner}
            onDismissPasskey={store.dismissPasskeyBanner}
            onToast={store.showToast}
            onNewContainer={() => void store.openModal('new-container')}
            onViewCreated={store.clearRecycledTab}
            viewSyncTick={store.viewSyncTick}
            showFavBar={store.settings.showFavBar !== false}
            agentTabDetails={store.agentTabDetails}
            agentPaused={store.agentPaused}
            onToggleAgentPause={store.toggleAgentPaused}
            onOpenAgentDrawer={() => void store.openModal('agent-drawer')}
          />
        </main>
      </div>

      {store.modal === 'settings' && (
        <SettingsModal
          settings={store.settings}
          activeContainerId={store.activeContainer?.id || null}
          initialTab={store.settingsInitialTab}
          onUpdate={store.updateSettings}
          onOpenCredentials={() => void store.openModal('credentials')}
          onClose={store.closeModal}
          onToast={store.showToast}
          onRefreshState={() => void store.refreshState()}
        />
      )}
      {store.modal === 'history' && (
        <HistoryModal
          containerId={store.activeContainer?.id || null}
          onOpenUrl={(url) => void store.openUrlInNewTab(url)}
          onClose={store.closeModal}
          onToast={store.showToast}
        />
      )}
      {store.modal === 'palette' && (
        <PaletteModal
          containers={store.state.containers}
          stripTitleBadge={store.settings.stripTitleBadge !== false}
          onClose={store.closeModal}
        />
      )}
      {store.modal === 'credentials' && (
        <CredentialsModal onClose={store.closeModal} onToast={store.showToast} />
      )}
      {store.modal === 'agent-drawer' && (
        <AgentDrawerModal onClose={store.closeModal} onToast={store.showToast} />
      )}
      {store.modal === 'new-container' && (
        <NewContainerModal onClose={store.closeModal} onCreated={() => void store.refreshState()} />
      )}
      {store.modal === 'container-auth' && store.modalContainer && (
        <ContainerAuthModal
          container={store.modalContainer}
          onClose={store.closeModal}
          onSaved={() => void store.refreshState()}
          onToast={store.showToast}
        />
      )}
      {store.modal === 'fav-edit' && store.editingFav && (
        <FavEditModal
          fav={store.editingFav}
          favorites={store.favorites}
          onClose={store.closeModal}
          onChanged={() => void store.refreshFavs(store.activeContainer?.id)}
        />
      )}
      {store.promptDialog && (
        <PromptModal dialog={store.promptDialog} onClose={store.closePrompt} />
      )}

      {store.toastMsg && <div className="center-toast">{store.toastMsg}</div>}
      {store.zoomHint !== null && <div className="zoom-pill">{store.zoomHint}%</div>}
    </div>
  )
}
