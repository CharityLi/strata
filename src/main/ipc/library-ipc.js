// 收藏夹 / 浏览历史 的 IPC（主进程侧）。
// 两者都按容器隔离，可在设置里切成全局共享；共享名由 scopeCid/scopeKind 决定。
// favorites / historyStore 是主进程后期才 new 出来的，所以这里用 getter 注入而不是值注入。
import path from 'node:path'

export function registerLibraryIpc({
  ipcMain, getFavorites, getHistory, scopeCid, scopeKind,
  getWindow, getGateway, dialog, fs, app,
}) {
  const favs = () => getFavorites()
  const hist = () => getHistory()

  // ── 收藏夹（按容器隔离，可在设置里切成全局共享）────────────────────────────
  const pushFavs = () => {
    try {
      const cid = scopeCid('favorites')
      getWindow()?.webContents.send('fxk:favs', { ...(favs()?.list(cid) || { folders: [], items: [] }), containerId: cid })
    } catch {}
    getGateway()?.notify?.()
  }
  ipcMain.handle('fxk:fav:list', (_e, cid) => ({ ...(favs()?.list(scopeCid('favorites', cid)) || { folders: [], items: [] }), containerId: scopeCid('favorites', cid) }))
  ipcMain.handle('fxk:fav:add', (_e, p) => {
    const r = favs()?.add({ ...(p || {}), containerId: scopeCid('favorites', p?.containerId) }) || null
    pushFavs(); return r
  })
  ipcMain.handle('fxk:fav:update', (_e, p) => { const r = favs()?.update(p?.id, p?.patch || {}) || null; pushFavs(); return r })
  ipcMain.handle('fxk:fav:remove', (_e, id) => { const r = favs()?.remove(id) ?? false; pushFavs(); return r })
  ipcMain.handle('fxk:fav:find', (_e, p) => {
    const url = typeof p === 'string' ? p : p?.url
    const cid = typeof p === 'object' ? p?.containerId : null
    return favs()?.findByUrl(url, scopeCid('favorites', cid)) || null
  })
  ipcMain.handle('fxk:fav:addFolder', (_e, p) => {
    const r = favs()?.addFolder(p?.name, p?.parentId, scopeCid('favorites', p?.containerId)) || null
    pushFavs(); return r
  })
  ipcMain.handle('fxk:fav:renameFolder', (_e, p) => { const r = favs()?.renameFolder(p?.id, p?.name) || null; pushFavs(); return r })
  ipcMain.handle('fxk:fav:removeFolder', (_e, id) => { const r = favs()?.removeFolder(id) ?? false; pushFavs(); return r })
  ipcMain.handle('fxk:fav:import', async (_e, cid) => {
    try {
      const r = await dialog.showOpenDialog(getWindow(), {
        title: '导入收藏夹（支持 Chrome / Edge / Safari 导出的 HTML）',
        filters: [{ name: '书签文件', extensions: ['html', 'htm'] }],
        properties: ['openFile'],
      })
      if (r.canceled || !r.filePaths?.[0]) return { ok: false, canceled: true }
      const html = fs.readFileSync(r.filePaths[0], 'utf8')
      const created = favs()?.importHtml(html, undefined, scopeCid('favorites', cid)) || { items: 0, folders: 0 }
      pushFavs()
      return { ok: true, ...created }
    } catch (e) { return { ok: false, error: e?.message } }
  })
  ipcMain.handle('fxk:fav:export', async (_e, cid) => {
    try {
      const r = await dialog.showSaveDialog(getWindow(), {
        title: '导出收藏夹',
        defaultPath: path.join(app.getPath('downloads'), 'FXK收藏夹.html'),
        filters: [{ name: '书签文件', extensions: ['html'] }],
      })
      if (r.canceled || !r.filePath) return { ok: false, canceled: true }
      fs.writeFileSync(r.filePath, favs()?.exportHtml(scopeCid('favorites', cid)) || '')
      return { ok: true, path: r.filePath }
    } catch (e) { return { ok: false, error: e?.message } }
  })

  // ── 浏览历史（同样按容器隔离，可在设置里切成全局共享）────────────────────────
  ipcMain.handle('fxk:history:list', (_e, p) => {
    const cid = scopeCid('history', p?.containerId)
    return {
      items: hist()?.list({ ...(p || {}), containerId: cid }) || [],
      stats: hist()?.stats(cid) || { total: 0, today: 0 },
      scopeGlobal: scopeKind('history') !== 'container',
    }
  })
  ipcMain.handle('fxk:history:remove', (_e, id) => hist()?.remove(id) ?? false)
  ipcMain.handle('fxk:history:clear', (_e, arg) => {
    const range = typeof arg === 'string' ? arg : arg?.range
    const cid = scopeCid('history', typeof arg === 'object' ? arg?.containerId : null)
    return hist()?.clear(range || 'all', cid) || { removed: 0, left: 0 }
  })
  ipcMain.handle('fxk:history:visit', (_e, p) => { hist()?.add(p || {}); return true })
}
