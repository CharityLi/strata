import fs from 'node:fs'
import path from 'node:path'

/**
 * 收藏夹（对标 Edge 的「收藏夹」）。
 *
 * 2026-11-05 起按容器隔离：一个容器（= 一个账号 / 一套登录态）一份收藏夹，
 * 互不可见。理由是多账号场景下把 A 公司的业务页面收藏混进 B 账号的收藏栏毫无意义。
 * 落盘仍是单个 userData/favorites.json，每条记录带 containerId；旧数据（没有
 * containerId）在启动时一次性归给当时的活动容器（assignOwner）。
 *
 * 结构：
 *   folders: [{ id, name, parentId, containerId }]   parentId ∈ { 'bar', 'other', folderId }
 *   items:   [{ id, title, url, folderId, containerId, createdAt }]
 * 'bar'   = 收藏夹栏（可在地址栏下方常驻显示）
 * 'other' = 其他收藏夹（导入的默认落点）
 */

export const BAR = 'bar'
export const OTHER = 'other'

const uid = (p) => p + '_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3)
const cid = (v) => (v ? String(v) : null)

function normalize(raw) {
  const d = raw && typeof raw === 'object' ? raw : {}
  const folders = Array.isArray(d.folders) ? d.folders.filter((f) => f && f.id && f.name).map((f) => ({
    id: String(f.id),
    name: String(f.name),
    parentId: f.parentId && f.parentId !== f.id ? String(f.parentId) : BAR,
    containerId: cid(f.containerId),
  })) : []
  const ids = new Set(folders.map((f) => f.id))
  const items = Array.isArray(d.items) ? d.items.filter((i) => i && i.url).map((i) => ({
    id: String(i.id || uid('f')),
    title: String(i.title || i.url),
    url: String(i.url),
    favicon: typeof i.favicon === 'string' ? i.favicon.slice(0, 20000) : '',
    folderId: i.folderId && (ids.has(String(i.folderId)) || i.folderId === BAR || i.folderId === OTHER) ? String(i.folderId) : BAR,
    containerId: cid(i.containerId),
    createdAt: Number(i.createdAt) || Date.now(),
  })) : []
  return { version: 2, folders, items }
}

export class Favorites {
  constructor({ dir, log = console.log } = {}) {
    this.file = path.join(dir, 'favorites.json')
    this.log = log
    this.data = normalize(this.read())
    this.saveTimer = null
  }

  read() {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { return null }
  }

  save(now = false) {
    if (now) {
      clearTimeout(this.saveTimer); this.saveTimer = null
      try { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)) } catch (e) { this.log('[favorites] save', e?.message) }
      return
    }
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.save(true) }, 120)
  }

  /**
   * containerId 给了就只返回该容器的收藏；不给返回全部（导出 / 统计用）。
   * 文件夹父级若被过滤掉，降级到收藏夹栏，避免渲染出悬空目录。
   */
  list(containerId) {
    const id = cid(containerId)
    if (!id) return this.data
    const folders = this.data.folders.filter((f) => f.containerId === id).map((f) => ({ ...f }))
    const keep = new Set(folders.map((f) => f.id))
    for (const f of folders) {
      if (f.parentId !== BAR && f.parentId !== OTHER && !keep.has(f.parentId)) f.parentId = BAR
    }
    return { version: 2, folders, items: this.data.items.filter((i) => i.containerId === id).map((i) => ({ ...i })) }
  }

  /** 旧数据（无 containerId）一次性归给某个容器；返回是否真的迁移过 */
  assignOwner(containerId) {
    const id = cid(containerId)
    if (!id) return false
    let n = 0
    for (const f of this.data.folders) if (!f.containerId) { f.containerId = id; n++ }
    for (const i of this.data.items) if (!i.containerId) { i.containerId = id; n++ }
    if (n) { this.save(true); this.log('[favorites] 已把 ' + n + ' 条旧收藏归给容器 ' + id) }
    return n > 0
  }

  /** 当前页是否已收藏（同一容器内比对） */
  findByUrl(url, containerId) {
    const u = String(url || '')
    const id = cid(containerId)
    return this.data.items.find((i) => i.url === u && (!id || i.containerId === id)) || null
  }

  add({ title, url, favicon, folderId = BAR, containerId } = {}) {
    const u = String(url || '').trim()
    if (!/^(https?|file):/i.test(u)) return null
    const id = cid(containerId)
    const fav = typeof favicon === 'string' ? favicon.slice(0, 20000) : ''
    const exist = this.findByUrl(u, id)
    if (exist) {
      if (title) exist.title = String(title)
      if (fav) exist.favicon = fav
      if (folderId) exist.folderId = this.validFolder(folderId, id)
      this.save(); return { item: exist, existed: true }
    }
    const item = {
      id: uid('f'),
      title: String(title || u).slice(0, 300),
      url: u,
      favicon: fav,
      folderId: this.validFolder(folderId, id),
      containerId: id,
      createdAt: Date.now(),
    }
    this.data.items.unshift(item)
    this.save()
    return { item, existed: false }
  }

  validFolder(folderId, containerId) {
    if (folderId === BAR || folderId === OTHER) return folderId
    const id = cid(containerId)
    return this.data.folders.some((f) => f.id === folderId && (!id || f.containerId === id)) ? folderId : BAR
  }

  update(id, patch = {}) {
    const it = this.data.items.find((i) => i.id === id)
    if (!it) return null
    if (typeof patch.title === 'string') it.title = patch.title.slice(0, 300) || it.url
    if (typeof patch.url === 'string' && /^(https?|file):/i.test(patch.url)) it.url = patch.url
    if (typeof patch.favicon === 'string') it.favicon = patch.favicon.slice(0, 20000)
    if (patch.folderId) it.folderId = this.validFolder(patch.folderId, it.containerId)
    this.save()
    return it
  }

  remove(id) {
    const n = this.data.items.length
    this.data.items = this.data.items.filter((i) => i.id !== id)
    this.save()
    return this.data.items.length !== n
  }

  addFolder(name, parentId = BAR, containerId) {
    const nm = String(name || '').trim()
    if (!nm) return null
    const id = cid(containerId)
    const f = { id: uid('fd'), name: nm.slice(0, 60), parentId: this.validFolder(parentId, id), containerId: id }
    this.data.folders.push(f)
    this.save()
    return f
  }

  renameFolder(id, name) {
    const f = this.data.folders.find((x) => x.id === id)
    if (!f) return null
    f.name = String(name || '').trim().slice(0, 60) || f.name
    this.save()
    return f
  }

  /** 删文件夹时连子里面的收藏一起删（与 Edge 一致） */
  removeFolder(id) {
    if (id === BAR || id === OTHER) return false
    const kill = new Set([id])
    let grew = true
    while (grew) {
      grew = false
      for (const f of this.data.folders) {
        if (kill.has(f.parentId) && !kill.has(f.id)) { kill.add(f.id); grew = true }
      }
    }
    this.data.folders = this.data.folders.filter((f) => !kill.has(f.id))
    this.data.items = this.data.items.filter((i) => !kill.has(i.folderId))
    this.save()
    return true
  }

  search(q, containerId) {
    const s = String(q || '').trim().toLowerCase()
    const pool = this.list(containerId).items
    if (!s) return pool
    return pool.filter((i) => i.title.toLowerCase().includes(s) || i.url.toLowerCase().includes(s))
  }

  /** 导入其它浏览器导出的 Netscape 书签 HTML，落到 targetFolder（默认「其他收藏夹」） */
  importHtml(html, targetFolder = OTHER, containerId) {
    const text = String(html || '')
    const id = cid(containerId)
    const rootFolder = this.validFolder(targetFolder, id)
    const created = { items: 0, folders: 0 }
    const TOKEN = /<H3[^>]*>([\s\S]*?)<\/H3>|<A\s+[^>]*?HREF\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/A>|<DL[^>]*>|<\/DL>/gi
    const stack = [{ folder: rootFolder }]
    let pending = null
    let m
    const dec = (s) => String(s || '')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
      .trim()
    while ((m = TOKEN.exec(text))) {
      const [raw, h3, href, anchor] = m
      if (/^<DL/i.test(raw)) {
        let folder = stack[stack.length - 1].folder
        if (pending) {
          const f = this.addFolder(dec(pending), folder, id)
          if (f) { folder = f.id; created.folders++ }
          pending = null
        }
        stack.push({ folder })
      } else if (/^<\/DL/i.test(raw)) {
        if (stack.length > 1) stack.pop()
      } else if (h3) {
        pending = h3
      } else if (href) {
        const url = String(href || '').trim()
        if (!/^(https?|file):/i.test(url)) continue
        const r = this.add({ title: dec(anchor) || url, url, folderId: stack[stack.length - 1].folder, containerId: id })
        if (r) created.items++
      }
    }
    this.save(true)
    return created
  }

  /** 导出为 Netscape 书签 HTML（Chrome / Edge / Safari 都能导入）。只要某个容器的？传 containerId */
  exportHtml(containerId) {
    const view = this.list(containerId)
    const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const lines = []
    lines.push('<!DOCTYPE NETSCAPE-Bookmark-file-1>')
    lines.push('<!-- This is an automatically generated file. It will be read and overwritten. -->')
    lines.push('<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">')
    lines.push('<TITLE>Bookmarks</TITLE>')
    lines.push('<H1>Bookmarks</H1>')
    lines.push('<DL><p>')
    const writeItems = (folderId, indent) => {
      const pad = '    '.repeat(indent)
      for (const it of view.items.filter((i) => i.folderId === folderId)) {
        lines.push(pad + '<DT><A HREF="' + esc(it.url) + '" ADD_DATE="' + Math.floor(it.createdAt / 1000) + '">' + esc(it.title) + '</A>')
      }
      for (const f of view.folders.filter((x) => x.parentId === folderId)) {
        lines.push(pad + '<DT><H3>' + esc(f.name) + '</H3>')
        lines.push(pad + '<DL><p>')
        writeItems(f.id, indent + 1)
        lines.push(pad + '</DL><p>')
      }
    }
    lines.push('    <DT><H3>收藏夹栏</H3>')
    lines.push('    <DL><p>')
    writeItems(BAR, 2)
    lines.push('    </DL><p>')
    lines.push('    <DT><H3>其他收藏夹</H3>')
    lines.push('    <DL><p>')
    writeItems(OTHER, 2)
    lines.push('    </DL><p>')
    lines.push('</DL><p>')
    return lines.join('\n') + '\n'
  }
}
