const { contextBridge, ipcRenderer } = require('electron')

// 侧边栏壳（sidebar.html）的桥：只做「读状态 / 改状态 / 操作站点页」，不碰任何容器与页签逻辑
contextBridge.exposeInMainWorld('sb', {
  get: () => ipcRenderer.invoke('fxk:sb:get'),
  set: (patch) => ipcRenderer.invoke('fxk:sb:set', patch || {}),
  activate: (id) => ipcRenderer.invoke('fxk:sb:activate', { id }),
  toggle: (open, source) => ipcRenderer.invoke('fxk:sb:toggle', { open, source }),
  // 第二参 siteId：带上就记到该站点名下（每站点各自宽度），不带则改全局默认宽度
  resize: (width, siteId) => ipcRenderer.send('fxk:sb:resize', { width, siteId: siteId ? String(siteId) : '' }),
  add: (p) => ipcRenderer.invoke('fxk:sb:add', p || {}),
  remove: (id) => ipcRenderer.invoke('fxk:sb:remove', { id }),
  rename: (id, name) => ipcRenderer.invoke('fxk:sb:rename', { id, name }),
  move: (id, dir) => ipcRenderer.invoke('fxk:sb:move', { id, dir }),
  // 长按拖拽排序：一次性提交整个 id 顺序
  reorder: (ids) => ipcRenderer.invoke('fxk:sb:reorder', { ids: Array.isArray(ids) ? ids : [] }),
  nav: (p) => ipcRenderer.invoke('fxk:sb:nav', p || {}),
  currentTabUrl: () => ipcRenderer.invoke('fxk:sb:current-tab-url'),
  openInTab: (url) => ipcRenderer.invoke('fxk:sb:open-in-tab', { url }),
  focusSite: () => ipcRenderer.invoke('fxk:sb:focus-site'),
  // 表单/管理面板要不要盖住站点页（站点页是原生视图，永远盖在壳之上，只能让它临时让位）
  sheet: (open) => ipcRenderer.send('fxk:sb:sheet', !!open),
  // 侧栏开关项（keepPlaying：收起侧栏时继续播放 —— 只对「侧栏整体收起」生效；切站点 / 切主窗口页签一律暂停，t62）
  settings: (patch) => ipcRenderer.invoke('fxk:sb:settings', patch || {}),
  // 站点图标的右键菜单交给主进程弹原生菜单（壳里的 DOM 菜单会被站点视图盖住、位置也会偏）
  siteMenu: (id, pos) => ipcRenderer.invoke('fxk:sb:site-menu', { id, x: pos && pos.x, y: pos && pos.y }),
  // 休眠 / 唤醒：休眠**不是**导航到 about:blank，而是「关闭网页」——
  // 主进程 hibernateSite 就是 closeSite：把该站点的 WebContentsView 从窗口摘掉、wc.close() 销毁、
  // running 集合里删掉，后台一个字节都不再跑（图标右下角的运行圆点同时消失）。
  // 唤醒 = 重新创建视图与 WebContents、回到站点首页（wakeSite → activate）。
  // 实现见 src/main/sidebar.js 的 hibernateSite / closeSite（t76 把注释与实现对齐，无行为变更）。
  hibernate: (id) => ipcRenderer.invoke('fxk:sb:hibernate', { id }),
  wake: (id) => ipcRenderer.invoke('fxk:sb:wake', { id }),
  drag: (on) => ipcRenderer.send('fxk:sb:drag', { on: !!on }),
  log: (m) => ipcRenderer.send('fxk:sb:log', String(m)),
  onState: (cb) => ipcRenderer.on('fxk:sb:state', (_e, d) => { try { cb(d) } catch (e) { console.error(e) } }),
  onFavicon: (cb) => ipcRenderer.on('fxk:sb:favicon', (_e, d) => { try { cb(d) } catch (e) { console.error(e) } }),
  onSite: (cb) => ipcRenderer.on('fxk:sb:site', (_e, d) => { try { cb(d) } catch (e) { console.error(e) } }),
  onSiteFail: (cb) => ipcRenderer.on('fxk:sb:site-fail', (_e, d) => { try { cb(d) } catch (e) { console.error(e) } }),
  onPlaying: (cb) => ipcRenderer.on('fxk:sb:playing', (_e, d) => { try { cb(d) } catch (e) { console.error(e) } }),
  onOpenSheet: (cb) => ipcRenderer.on('fxk:sb:open-sheet', (_e, payload) => { try { cb(payload) } catch (e) { console.error(e) } }),
})
