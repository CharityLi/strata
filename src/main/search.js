/**
 * 搜索引擎：地址栏/起始页输入的不是网址时，把它变成一条搜索 URL。
 *
 * 特点：
 *  · 支持全套内置常用引擎（默认 Bing）+ 用户自定义搜索引擎（settings.customSearchEngines）；
 *  · 0ms 零阻塞直接生成搜索 URL，不再在回车主路径用 node:https 探测；
 *  · 当使用默认 Bing 且真实 Chromium WebContents 触发 did-fail-load 时，
 *    自动标记短暂降级并切百度，5 分钟内优先走百度，Bing 恢复后自动复原。
 */
import {
  BUILTIN_SEARCH_ENGINES,
  DEFAULT_SEARCH_ENGINE_ID,
  resolveSearchEngine,
  formatSearchUrl,
} from '../shared/search-engines.js'

export const ENGINES = Object.fromEntries(
  BUILTIN_SEARCH_ENGINES.map((e) => [
    e.id,
    {
      ...e,
      build: (q) => formatSearchUrl(e.urlTemplate, q),
    },
  ]),
)

const FAIL_TTL = 5 * 60 * 1000 // Bing 真实加载失败后 5 分钟内优先走百度

let bingFailedAt = 0

/** 匹配所有 Bing 域名（含 www.bing.com / cn.bing.com / bing.com） */
export function isBingHost (url) {
  return /^https?:\/\/(?:[a-z0-9-]+\.)*bing\.com(?:\/|$|:|\?|#)/i.test(String(url || ''))
}

/** 真实 WebContents 加载 Bing 失败时标记短暂降级 */
export function markBingFailed () {
  bingFailedAt = Date.now()
}

/** Bing 真实加载成功时立即恢复 */
export function markBingOk () {
  bingFailedAt = 0
}

/** 兼容旧导出：当前 Bing 是否处于可用状态（不再阻塞发起 node:https 探测） */
export function probeBing (force = false) {
  if (force) bingFailedAt = 0
  const degraded = bingFailedAt > 0 && (Date.now() - bingFailedAt < FAIL_TTL)
  return Promise.resolve(!degraded)
}

/** 把输入变成搜索 URL（零阻塞）。支持所有内置 + 自定义引擎；默认 Bing 近期失败过则自动降级百度 */
export async function buildSearchUrl (query, engineId = DEFAULT_SEARCH_ENGINE_ID, customEngines = []) {
  const q = String(query || '').trim()
  if (!q) return null
  const engine = resolveSearchEngine(engineId, customEngines)
  if (engine.id === 'bing') {
    const degraded = bingFailedAt > 0 && (Date.now() - bingFailedAt < FAIL_TTL)
    if (degraded) {
      return {
        url: ENGINES.baidu.build(q),
        engine: 'baidu',
        label: ENGINES.baidu.label,
        fallback: true,
      }
    }
  }
  return {
    url: formatSearchUrl(engine.urlTemplate, q),
    engine: engine.id,
    label: engine.label,
    fallback: false,
  }
}

export function clearProbeCache () {
  bingFailedAt = 0
}
