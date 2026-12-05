/**
 * 搜索引擎清单（内置常用引擎 + 自定义引擎归一化与 URL 生成）。
 * 默认引擎为 Bing（bing），供主进程（src/main）、壳渲染层（src/ui）与起始页共用。
 */

export const DEFAULT_SEARCH_ENGINE_ID = 'bing'

export const BUILTIN_SEARCH_ENGINES = [
  {
    id: 'bing',
    label: 'Bing（必应）',
    short: 'B',
    color: '#0ea5e9',
    icon: 'https://www.bing.com/favicon.ico',
    icons: ['https://www.bing.com/favicon.ico', 'https://cn.bing.com/favicon.ico'],
    urlTemplate: 'https://www.bing.com/search?q={q}',
    builtin: true,
  },
  {
    id: 'google',
    label: 'Google',
    short: 'G',
    color: '#4285f4',
    icon: 'https://www.google.com/favicon.ico',
    icons: ['https://www.google.com/favicon.ico', 'https://www.google.com/s2/favicons?domain=google.com&sz=64'],
    urlTemplate: 'https://www.google.com/search?q={q}',
    builtin: true,
  },
  {
    id: 'baidu',
    label: '百度',
    short: '度',
    color: '#2563eb',
    icon: 'https://www.baidu.com/favicon.ico',
    icons: ['https://www.baidu.com/favicon.ico'],
    urlTemplate: 'https://www.baidu.com/s?wd={q}',
    builtin: true,
  },
  {
    id: 'duckduckgo',
    label: 'DuckDuckGo',
    short: 'D',
    color: '#de5833',
    icon: 'https://duckduckgo.com/favicon.ico',
    icons: ['https://duckduckgo.com/favicon.ico'],
    urlTemplate: 'https://duckduckgo.com/?q={q}',
    builtin: true,
  },
  {
    id: 'sogou',
    label: '搜狗',
    short: '搜',
    color: '#f97316',
    icon: 'https://www.sogou.com/images/logo/new/favicon.ico',
    icons: ['https://www.sogou.com/images/logo/new/favicon.ico', 'https://www.sogou.com/favicon.ico'],
    urlTemplate: 'https://www.sogou.com/web?query={q}',
    builtin: true,
  },
  {
    id: 'zhihu',
    label: '知乎',
    short: '知',
    color: '#0066ff',
    icon: 'https://static.zhihu.com/heifetz/favicon.ico',
    icons: ['https://static.zhihu.com/heifetz/favicon.ico', 'https://www.zhihu.com/favicon.ico'],
    urlTemplate: 'https://www.zhihu.com/search?type=content&q={q}',
    builtin: true,
  },
  {
    id: 'github',
    label: 'GitHub',
    short: 'GH',
    color: '#334155',
    icon: 'https://github.githubassets.com/favicons/favicon.png',
    icons: ['https://github.githubassets.com/favicons/favicon.png', 'https://github.com/favicon.ico'],
    urlTemplate: 'https://github.com/search?q={q}',
    builtin: true,
  },
  {
    id: 'bilibili',
    label: '哔哩哔哩',
    short: 'B站',
    color: '#fb7299',
    icon: 'https://www.bilibili.com/favicon.ico',
    icons: ['https://www.bilibili.com/favicon.ico', 'https://search.bilibili.com/favicon.ico'],
    urlTemplate: 'https://search.bilibili.com/all?keyword={q}',
    builtin: true,
  },
  {
    id: 'perplexity',
    label: 'Perplexity',
    short: 'P',
    color: '#14b8a6',
    icon: 'https://www.perplexity.ai/favicon.ico',
    icons: ['https://www.perplexity.ai/favicon.ico'],
    urlTemplate: 'https://www.perplexity.ai/search?q={q}',
    builtin: true,
  },
]

const CUSTOM_PALETTE = ['#6366f1', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981', '#06b6d4', '#ef4444', '#3b82f6']

export function engineColorFor (seed) {
  const s = String(seed || 'custom')
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return CUSTOM_PALETTE[h % CUSTOM_PALETTE.length]
}

export function engineShortFor (label) {
  const s = String(label || '').trim()
  if (!s) return '搜'
  const ascii = /^[A-Za-z0-9]{1,2}\b/.exec(s)
  if (ascii) return ascii[0].toUpperCase()
  return s.slice(0, 1).toUpperCase()
}

/** 校验并清洗搜索 URL 模板（必须是 http/https；支持 {q} 或 %s，兼容自动统一成 {q}） */
export function normalizeSearchTemplate (raw) {
  let s = String(raw || '').trim()
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) {
    if (/^[a-z0-9.-]+(?::\d{1,5})?(?:\/|\?|$)/i.test(s)) s = 'https://' + s
    else return ''
  }
  s = s.replace(/%s/gi, '{q}')
  try {
    // 用占位值验证 URL 结构合法性
    const probe = s.includes('{q}') ? s.replace(/\{q\}/g, 'test') : s
    const u = new URL(probe)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    if (!u.hostname) return ''
  } catch {
    return ''
  }
  return s
}

/** 归一化自定义搜索引擎数组 */
export function normalizeCustomSearchEngines (input) {
  if (!Array.isArray(input)) return []
  const builtinIds = new Set(BUILTIN_SEARCH_ENGINES.map((e) => e.id))
  const seen = new Set()
  const out = []
  for (const item of input) {
    if (!item || typeof item !== 'object') continue
    const label = String(item.label || item.name || '').trim().slice(0, 32)
    const urlTemplate = normalizeSearchTemplate(item.urlTemplate || item.url || '')
    if (!label || !urlTemplate) continue
    let id = String(item.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '')
    if (!id || builtinIds.has(id) || seen.has(id)) {
      id = 'custom_' + Math.random().toString(36).slice(2, 9)
    }
    seen.add(id)
    const rawColor = String(item.color || '').trim()
    const color = /^#[0-9a-f]{6}$/i.test(rawColor) ? rawColor : engineColorFor(label)
    const short = String(item.short || '').trim().slice(0, 2) || engineShortFor(label)
    const rawIcon = String(item.icon || '').trim()
    const icon = /^https?:\/\/|^data:image\//i.test(rawIcon) ? rawIcon : ''
    out.push({
      id,
      label,
      short,
      color,
      ...(icon ? { icon } : {}),
      urlTemplate,
      builtin: false,
      custom: true,
    })
    if (out.length >= 30) break
  }
  return out
}

/** 获取完整引擎列表（内置 + 自定义） */
export function getAllSearchEngines (customEngines = []) {
  return [...BUILTIN_SEARCH_ENGINES, ...normalizeCustomSearchEngines(customEngines)]
}

/** 按 ID 解析目标搜索引擎，找不到时回落默认 Bing */
export function resolveSearchEngine (engineId, customEngines = []) {
  const all = getAllSearchEngines(customEngines)
  const id = String(engineId || '').trim()
  return all.find((e) => e.id === id) || all[0]
}

/** 用模板与关键词拼接最终搜索 URL */
export function formatSearchUrl (urlTemplate, query) {
  const q = String(query || '').trim()
  if (!q) return ''
  const tpl = normalizeSearchTemplate(urlTemplate) || BUILTIN_SEARCH_ENGINES[0].urlTemplate
  const encoded = encodeURIComponent(q)
  if (tpl.includes('{q}')) return tpl.replace(/\{q\}/g, encoded)
  return tpl + encoded
}

/** 提取引擎域名用于界面副标题显示 */
export function engineHostOf (urlTemplate) {
  try {
    const u = new URL(String(urlTemplate || '').replace(/\{q\}/g, 'test'))
    return u.hostname.replace(/^www\./i, '')
  } catch {
    return ''
  }
}

/** 返回搜索引擎的真实网站图标候选列表（按优先级排列，全部失败时由 UI 回退字母徽标） */
export function engineIconCandidates (engine) {
  if (!engine || typeof engine !== 'object') return []
  const list = []
  const push = (u) => {
    const s = String(u || '').trim()
    if (s && !list.includes(s)) list.push(s)
  }
  push(engine.icon)
  if (Array.isArray(engine.icons)) {
    for (const u of engine.icons) push(u)
  }
  try {
    const u = new URL(String(engine.urlTemplate || '').replace(/\{q\}/g, 'test'))
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      push(`${u.origin}/favicon.ico`)
      const parts = u.hostname.split('.')
      if (parts.length > 2) {
        const root = parts.slice(-2).join('.')
        push(`https://www.${root}/favicon.ico`)
        push(`https://${root}/favicon.ico`)
      }
      push(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(u.hostname)}&sz=64`)
    }
  } catch {}
  return list
}
