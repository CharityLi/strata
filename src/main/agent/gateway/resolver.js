// 容器寻址（id / 名称 / 名称片段 / 序号 / 省略）

export function makeResolver(manager) {
  return function resolveContainer(ref) {
    const all = manager.list()
    if (!all.length) throw new Error('当前没有任何容器')
    if (ref === undefined || ref === null || ref === '') {
      if (all.length === 1) return all[0].id
      if (manager.activeId) return manager.activeId
      throw new Error('未指定容器，且没有当前容器')
    }
    const s = String(ref).trim()
    const byId = all.find((c) => c.id === s)
    if (byId) return byId.id
    const byName = all.find((c) => c.name === s)
    if (byName) return byName.id
    const byLike = all.find((c) => c.name.includes(s) || s.includes(c.name))
    if (byLike) return byLike.id
    const n = Number(s)
    if (Number.isInteger(n) && n >= 1 && n <= all.length) return all[n - 1].id
    throw new Error(`找不到容器「${ref}」。可用：` + all.map((c, i) => `${i + 1}.${c.name}(${c.id})`).join(' / '))
  }
}
