/**
 * 轻量浮层视图（popover.html）专用 preload。
 * 直接复用主进程数据 API（下载 / 收藏 / 主题 / 查找 / 历史），不再做 DOM 镜像克隆。
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('fxkPopover', {
  close: (reason) => ipcRenderer.send('fxk:popover:close', { reason: reason || 'dismiss' }),
  action: (type, payload) => ipcRenderer.send('fxk:popover:action', { type, payload: payload || {} }),
  onShow: (cb) => {
    const fn = (_e, p) => cb(p)
    ipcRenderer.on('fxk:popover:show', fn)
    return () => ipcRenderer.removeListener('fxk:popover:show', fn)
  },
  onUpdate: (cb) => {
    const fn = (_e, p) => cb(p)
    ipcRenderer.on('fxk:popover:update', fn)
    return () => ipcRenderer.removeListener('fxk:popover:update', fn)
  },
  onHide: (cb) => {
    const fn = () => cb()
    ipcRenderer.on('fxk:popover:hide', fn)
    return () => ipcRenderer.removeListener('fxk:popover:hide', fn)
  },
})

contextBridge.exposeInMainWorld('fxk', {
  platform: process.platform,
  downloads: () => ipcRenderer.invoke('fxk:downloads:list'),
  openDownload: (id) => ipcRenderer.invoke('fxk:downloads:open', id),
  openDownloadFile: (id) => ipcRenderer.invoke('fxk:downloads:openFile', id),
  openDownloadsDir: () => ipcRenderer.invoke('fxk:downloads:openDir'),
  clearDownloads: (mode) => ipcRenderer.invoke('fxk:downloads:clear', mode),
  pauseDownload: (id) => ipcRenderer.invoke('fxk:downloads:pause', id),
  resumeDownload: (id) => ipcRenderer.invoke('fxk:downloads:resume', id),
  cancelDownload: (id) => ipcRenderer.invoke('fxk:downloads:cancel', id),
  removeDownload: (id) => ipcRenderer.invoke('fxk:downloads:remove', id),
  copyDownloadUrl: (id) => ipcRenderer.invoke('fxk:downloads:copyUrl', id),
  copyDownloadFile: (id) => ipcRenderer.invoke('fxk:downloads:copyFile', id),
  previewDownload: (id) => ipcRenderer.invoke('fxk:downloads:preview', id),
  downloadThumb: (id) => ipcRenderer.invoke('fxk:downloads:thumb', id),
  dlAdd: (p) => ipcRenderer.invoke('fxk:dl:add', p),
  dlCancel: (id) => ipcRenderer.invoke('fxk:dl:cancel', id),
  onDownloads: (cb) => {
    const fn = (_e, d) => cb(d)
    ipcRenderer.on('fxk:downloads', fn)
    return () => ipcRenderer.removeListener('fxk:downloads', fn)
  },
  fav: {
    list: (containerId) => ipcRenderer.invoke('fxk:fav:list', containerId),
    add: (p) => ipcRenderer.invoke('fxk:fav:add', p),
    update: (id, patch) => ipcRenderer.invoke('fxk:fav:update', { id, patch }),
    remove: (id) => ipcRenderer.invoke('fxk:fav:remove', id),
    addFolder: (name, parentId, containerId) => ipcRenderer.invoke('fxk:fav:addFolder', { name, parentId, containerId }),
    renameFolder: (id, name) => ipcRenderer.invoke('fxk:fav:renameFolder', { id, name }),
    removeFolder: (id) => ipcRenderer.invoke('fxk:fav:removeFolder', id),
    importHtml: (containerId) => ipcRenderer.invoke('fxk:fav:import', containerId),
    exportHtml: (containerId) => ipcRenderer.invoke('fxk:fav:export', containerId),
    onList: (cb) => {
      const fn = (_e, d) => cb(d)
      ipcRenderer.on('fxk:favs', fn)
      return () => ipcRenderer.removeListener('fxk:favs', fn)
    },
  },
  findRun: (wcId, text, options, tabId) => ipcRenderer.invoke('fxk:find:run', { wcId, tabId, text, options }),
  findEditor: (wcId, text, opts, tabId) => ipcRenderer.invoke('fxk:find:editor', { wcId, tabId, text, forward: opts && opts.forward, findNext: opts && opts.findNext }),
  findEditorList: (wcId, text, limit, tabId) => ipcRenderer.invoke('fxk:find:editorList', { wcId, tabId, text, limit }),
  findEditorGoto: (wcId, line, col, len, tabId) => ipcRenderer.invoke('fxk:find:editorGoto', { wcId, tabId, line, col, len }),
  findStop: (wcId, action, tabId) => ipcRenderer.invoke('fxk:find:stop', { wcId, tabId, action }),
  zoom: (mode, tabId, from) => ipcRenderer.invoke('fxk:zoom', { mode, tabId, from }),
  onFindResult: (cb) => {
    const fn = (_e, p) => cb(p)
    ipcRenderer.on('fxk:find-result', fn)
    return () => ipcRenderer.removeListener('fxk:find-result', fn)
  },
  setSettings: (patch) => ipcRenderer.invoke('fxk:settings:set', patch),
  getSettings: () => ipcRenderer.invoke('fxk:settings:get'),
})
