import { nid } from './util.js'

/** 人工可选的 6 个分组色 —— 刻意不含绿色：绿色留给 Agent 自动创建的分组。 */
export const GROUP_COLORS = ['#3b82f6', '#8b5cf6', '#ec4899', '#f59e0b', '#06b6d4', '#ef4444']
export const AGENT_GROUP_COLOR = '#22c55e'
// Agent 打开的页签统一归档到这个组（绿色、置顶），用完由 Agent 自己调 close_group 清掉
export const AGENT_AUTO_GROUP = 'Agent Auto'

/** 按网址自动归组：纷享「前端业务页」与「后台管理页」各自归到固定分组（颜色可手工改）。 */
// 自动分组在标签栏里的固定先后：CRM 永远在 Backstages 之上
export const AUTO_GROUP_ORDER = ['crm', 'backstage']
export const AUTO_GROUP_SPEC = {
  crm: { name: 'CRM', color: '#f59e0b' },
  backstage: { name: 'Backstages', color: '#3b82f6' },
}

/** 判断网址属于哪类纷享页面；非纷享域名或无法识别返回 null。 */
export function classifyFxkUrl(url) {
  let u = null
  try { u = new URL(String(url || '')) } catch { return null }
  const host = u.hostname.toLowerCase()
  if (!/(^|\.)fxiaoke\.com$/.test(host)) return null
  const p = u.pathname || ''
  if (/^\/XV\/UI\/manage(\/|$)/i.test(p)) return 'backstage'
  if (/^\/XV\/UI\/Home(\/|$)/i.test(p)) return 'crm'
  if (/^\/XV\/Home(\/|$)/i.test(p)) return 'crm'
  return null
}

/**
 * 网址片段 → 是否命中。pattern 里的 * 通配任意字符，其余按字面量比较；
 * 整体不锚定两端，所以「fxiaoke.com/XV/UI/manage」这种写法等于「包含」匹配。
 */
export function urlMatchesPattern(url, pattern) {
  const u = String(url || '')
  const p = String(pattern || '').trim()
  if (!u || !p) return false
  const esc = p.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
  try { return new RegExp(esc, 'i').test(u) } catch { return false }
}

/**
 * 规范化分组的「快捷网址」：点分组头的 + 时弹出来的那批入口。
 * 只认 http(s)，最多 12 条；名字留空就用域名兜底，保证弹层里永远有字可显示。
 */
export function normalizeShortcuts(input) {
  const out = []
  const arr = Array.isArray(input) ? input : []
  for (const raw of arr) {
    if (!raw) continue
    const url = String(raw.url || '').trim().slice(0, 2000)
    if (!/^https?:\/\//i.test(url)) continue
    let name = String(raw.name || '').trim().slice(0, 30)
    if (!name) { try { name = new URL(url).hostname } catch { name = url } }
    const id = String(raw.id || '').trim() || nid('gs')
    out.push({ id, name, url })
    if (out.length >= 12) break
  }
  return out
}

/** 规范化手动分组规则：去空、限长、补 id、颜色只认 6 个人工色。 */
export function normalizeGroupRules(input) {
  const out = []
  const arr = Array.isArray(input) ? input : []
  for (const raw of arr) {
    if (!raw) continue
    const name = String(raw.name || '').trim().slice(0, 40)
    if (!name) continue
    const id = String(raw.id || '').trim() || nid('gr')
    const color = GROUP_COLORS.includes(raw.color) ? raw.color : GROUP_COLORS[out.length % GROUP_COLORS.length]
    const rules = (Array.isArray(raw.rules) ? raw.rules : [])
      .map((x) => String(x || '').trim()).filter(Boolean).slice(0, 50)
    out.push({ id, name, color, rules, shortcuts: normalizeShortcuts(raw.shortcuts) })
    if (out.length >= 30) break
  }
  return out
}
