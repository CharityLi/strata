/**
 * 数据归属：收藏 / 历史 / 下载 三块数据的「跟随容器 还是 全局共享」判定。
 *
 * 2026-11-05 鱼仔要求可在设置里手工调：
 *   'container' = 每个容器独立一份（A 账号的收藏/历史不出现在 B 账号里）
 *   'global'    = 所有容器共享一份
 * 默认：收藏夹、历史记录跟随容器；下载记录全局共享（文件本身也都在同一个下载目录）。
 *
 * 从 index.js 抽出来，是为了让 downloads/*、ipc/favorites、ipc/history 共用同一份判定，
 * 避免三处各写一遍后设置项行为不一致。
 */

export function createScope({ getManager, session }) {
  function scopeKind(key) {
    try {
      const m = getManager()
      const sc = m?.readSettings?.()?.scope || m?.settings?.scope || {}
      return sc[key] === 'container' ? 'container' : 'global'
    } catch { return key === 'downloads' ? 'global' : 'container' }
  }

  /** 当前应使用的容器 id：全局共享时为 null（= 不隔离） */
  function scopeCid(key, explicit) {
    if (scopeKind(key) !== 'container') return null
    const m = getManager()
    return (explicit && String(explicit)) || m?.activeId || null
  }

  /** 某个 session 属于哪个容器（每个容器一个 partition，一个 session） */
  function containerIdOfSession(ses) {
    try {
      const m = getManager()
      const list = m?.containers instanceof Map ? [...m.containers.values()] : (m?.containers || [])
      for (const c of list) {
        if (!c || !c.partition) continue
        try { if (session.fromPartition(c.partition) === ses) return c.id } catch {}
      }
    } catch {}
    return null
  }

  return { scopeKind, scopeCid, containerIdOfSession }
}
