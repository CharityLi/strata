import fs from 'node:fs'

/**
 * 工作区（Workspaces）：把「容器 + 分组 + 页签」整套布局存成命名快照，一键整体切回。
 *
 * 关键设计：快照里记的是每个容器自己的 partition（persist:fxk-xxx）。
 * 恢复时——
 *   ① 容器还在（同名同分区）：原地清空页签再按快照重建，登录态完全不动；
 *   ② 容器被删掉了：用**同一个 partition** 新建容器 —— 磁盘上的 session
 *      （cookie / localStorage / 已登录状态）还在，用户不用重新输密码。
 * 这就是「工作区切换不丢登录」的全部秘密，不要改成新建随机分区。
 */
export function createWorkspaceStore(manager, { file, log = console.log } = {}) {
  let items = []
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (raw && Array.isArray(raw.items)) items = raw.items
  } catch {}

  const nid = () => 'w_' + Math.random().toString(36).slice(2, 9)

  function save() {
    try { fs.writeFileSync(file, JSON.stringify({ items }, null, 2)) } catch (e) { log('[workspace] save failed', e?.message) }
  }

  function brief(w) {
    return {
      id: w.id,
      name: w.name,
      createdAt: w.createdAt,
      updatedAt: w.updatedAt,
      containers: (w.snapshot?.containers || []).map((c) => ({
        name: c.name,
        tabs: (c.tabs || []).length,
      })),
      tabCount: (w.snapshot?.containers || []).reduce((n, c) => n + (c.tabs || []).length, 0),
    }
  }

  function list() { return items.map(brief) }

  function saveCurrent(name, id) {
    const snap = manager.workspaceSnapshot()
    const title = String(name || '').trim() || '未命名工作区'
    const now = Date.now()
    let rec = id ? items.find((w) => w.id === id) : null
    if (rec) { rec.name = title; rec.snapshot = snap; rec.updatedAt = now }
    else {
      rec = { id: nid(), name: title, createdAt: now, updatedAt: now, snapshot: snap }
      items.push(rec)
    }
    save()
    log('[workspace] saved', rec.name, (snap.containers || []).length + ' containers')
    return brief(rec)
  }

  function apply(id) {
    const rec = items.find((w) => w.id === id)
    if (!rec) return { ok: false, error: 'workspace not found' }
    const r = manager.applyWorkspaceSnapshot(rec.snapshot)
    log('[workspace] applied', rec.name, JSON.stringify(r))
    return { ok: true, workspace: brief(rec), result: r }
  }

  function remove(id) {
    const n = items.length
    items = items.filter((w) => w.id !== id)
    if (items.length !== n) { save(); return true }
    return false
  }

  function rename(id, name) {
    const rec = items.find((w) => w.id === id)
    if (!rec || !String(name || '').trim()) return false
    rec.name = String(name).trim().slice(0, 60)
    rec.updatedAt = Date.now()
    save(); return true
  }

  return { list, saveCurrent, apply, remove, rename, file }
}
