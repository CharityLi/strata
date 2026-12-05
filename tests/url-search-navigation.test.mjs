import test from 'node:test'
import assert from 'node:assert/strict'
import {
  looksLikeUrl,
  normalizeInputUrl,
  isInternalNewtabUrl,
  isInternalErrorUrl,
  extractErrorTargetUrl,
  displayUrl,
} from '../src/shared/url-input.js'
import { buildSearchUrl, markBingFailed, clearProbeCache, isBingHost } from '../src/main/search.js'
import {
  BUILTIN_SEARCH_ENGINES,
  DEFAULT_SEARCH_ENGINE_ID,
  normalizeSearchTemplate,
  normalizeCustomSearchEngines,
  resolveSearchEngine,
  formatSearchUrl,
  engineIconCandidates,
} from '../src/shared/search-engines.js'

test('looksLikeUrl: 识别合法公网域名、带协议地址、本机、IPv4/IPv6、内网 host:port', () => {
  const validUrls = [
    'https://www.fxiaoke.com/',
    'http://192.168.1.10:7864/dashboard/',
    'github.com',
    'github.com/user/repo?tab=1#top',
    'www.baidu.com',
    'claude.ai',
    'web.dev',
    'bun.sh',
    'docs.rs',
    'localhost',
    'localhost:3000/api',
    '127.0.0.1:7788/?privacy=0',
    '192.168.1.10',
    '192.168.1.10:5666/login',
    '[::1]:8080/test',
    'nas:5666',
    'nas:7864/accounts/',
    'my-nas.local',
    'router.lan/admin',
    'about:blank',
    'view-source:https://example.com',
  ]
  for (const u of validUrls) {
    assert.equal(looksLikeUrl(u), true, `应识别为网址: ${u}`)
  }
})

test('looksLikeUrl: 排除搜索词、版本号、小数、文件名、时间格式、不完整协议', () => {
  const queries = [
    '',
    '   ',
    'ip纯净度',
    'hello world',
    'github.com search',
    '3.14',
    'v2.3.7',
    'gpt-5.4',
    'python3.12',
    '1.2.3',
    '999.999.999.999',
    '12:30',
    '3:14',
    'config.json',
    'app.log',
    'vue.js',
    'index.html',
    'README.md',
    'Strata-2.1.2.dmg',
    'report.pdf',
    'https://',
    'http:',
  ]
  for (const q of queries) {
    assert.equal(looksLikeUrl(q), false, `应识别为搜索词而非网址: ${q}`)
  }
})

test('normalizeInputUrl: 内网/IP/host:port/mDNS 补 http://，公网域名补 https://', () => {
  assert.equal(normalizeInputUrl('github.com'), 'https://github.com')
  assert.equal(normalizeInputUrl('https://github.com/a'), 'https://github.com/a')
  assert.equal(normalizeInputUrl('localhost:3000'), 'http://localhost:3000')
  assert.equal(normalizeInputUrl('192.168.1.10:7864/login'), 'http://192.168.1.10:7864/login')
  assert.equal(normalizeInputUrl('[::1]:8080'), 'http://[::1]:8080')
  assert.equal(normalizeInputUrl('nas:5666'), 'http://nas:5666')
  assert.equal(normalizeInputUrl('nas.local'), 'http://nas.local')
  assert.equal(normalizeInputUrl('router.lan/status'), 'http://router.lan/status')
})

test('错误页与起始页 URL 工具：displayUrl 还原错误页目标网址', () => {
  const errUrl = 'file:///Applications/Strata.app/src/renderer/error.html?url=' + encodeURIComponent('http://nas:5666/login') + '&code=-105&desc=ERR_NAME_NOT_RESOLVED'
  assert.equal(isInternalErrorUrl(errUrl), true)
  assert.equal(extractErrorTargetUrl(errUrl), 'http://nas:5666/login')
  assert.equal(displayUrl(errUrl), 'http://nas:5666/login')
  assert.equal(isInternalNewtabUrl('file:///app/src/renderer/newtab.html?recent=%5B%5D'), true)
  assert.equal(displayUrl('file:///app/src/renderer/newtab.html?recent=%5B%5D'), '')
  assert.equal(displayUrl('about:blank'), '')
  assert.equal(displayUrl('https://www.fxiaoke.com/'), 'https://www.fxiaoke.com/')
})

test('search.js: 无阻塞即时生成搜索 URL，且 Bing 故障标记后自动降级百度，覆盖 cn.bing.com', async () => {
  clearProbeCache()
  const t0 = Date.now()
  const r1 = await buildSearchUrl('ip纯净度', 'bing')
  const elapsed = Date.now() - t0
  assert.ok(elapsed < 100, `buildSearchUrl 不应阻塞网络探测，实测 ${elapsed}ms`)
  assert.equal(r1.engine, 'bing')
  assert.equal(r1.url, 'https://www.bing.com/search?q=' + encodeURIComponent('ip纯净度'))

  markBingFailed()
  const r2 = await buildSearchUrl('ip纯净度', 'bing')
  assert.equal(r2.engine, 'baidu')
  assert.equal(r2.fallback, true)
  assert.equal(r2.url, 'https://www.baidu.com/s?wd=' + encodeURIComponent('ip纯净度'))

  const r3 = await buildSearchUrl('test', 'baidu')
  assert.equal(r3.engine, 'baidu')
  assert.equal(r3.fallback, false)

  assert.equal(isBingHost('https://www.bing.com/search?q=1'), true)
  assert.equal(isBingHost('https://cn.bing.com/search?q=1'), true)
  assert.equal(isBingHost('https://bing.com/'), true)
  assert.equal(isBingHost('https://www.baidu.com/s?wd=1'), false)
  clearProbeCache()
})

test('newtab.js normalizeUrl 与 shared/url-input.js 规则完全一致', async () => {
  const fs = await import('node:fs')
  const src = fs.readFileSync(new URL('../src/renderer/newtab.js', import.meta.url), 'utf8')
  const m = /var NON_WEB_FILE_EXTS = [\s\S]*?function normalizeUrl\(v\) \{[\s\S]*?\n  \}/.exec(src)
  assert.ok(m, '应在 newtab.js 中找到 normalizeUrl 实现')
  const fn = new Function(m[0] + '\nreturn normalizeUrl;')()
  const samples = [
    'github.com',
    'https://www.fxiaoke.com/',
    'localhost:3000',
    '192.168.1.10:7864/login',
    '[::1]:8080',
    'nas:5666',
    'nas.local',
    '3.14',
    'v2.3.7',
    'gpt-5.4',
    '12:30',
    'config.json',
    'app.log',
    'README.md',
    'ip纯净度',
    'hello world',
  ]
  for (const s of samples) {
    const expected = looksLikeUrl(s) ? normalizeInputUrl(s) : ''
    assert.equal(fn(s), expected, `newtab normalizeUrl("${s}") 与共享规则不一致`)
  }
})

test('search-engines: 默认 Bing + 常用内置引擎 + 自定义引擎归一化与 URL 生成', async () => {
  assert.equal(DEFAULT_SEARCH_ENGINE_ID, 'bing')
  assert.equal(BUILTIN_SEARCH_ENGINES[0].id, 'bing')
  const ids = new Set(BUILTIN_SEARCH_ENGINES.map((e) => e.id))
  for (const id of ['bing', 'google', 'baidu', 'duckduckgo', 'sogou', 'zhihu', 'github', 'bilibili', 'perplexity']) {
    assert.ok(ids.has(id), `应内置常用引擎: ${id}`)
  }

  assert.equal(normalizeSearchTemplate('https://juejin.cn/search?query=%s'), 'https://juejin.cn/search?query={q}')
  assert.equal(normalizeSearchTemplate('juejin.cn/search?query={q}'), 'https://juejin.cn/search?query={q}')
  assert.equal(normalizeSearchTemplate('javascript:alert(1)'), '')

  const custom = normalizeCustomSearchEngines([
    { id: 'my_juejin', label: '掘金', urlTemplate: 'https://juejin.cn/search?query=%s' },
    { id: 'bing', label: '重名防冲突', urlTemplate: 'https://example.com/?s={q}' },
    { id: 'bad', label: '非法协议', urlTemplate: 'javascript:void(0)' },
  ])
  assert.equal(custom.length, 2)
  assert.equal(custom[0].id, 'my_juejin')
  assert.equal(custom[0].urlTemplate, 'https://juejin.cn/search?query={q}')
  assert.notEqual(custom[1].id, 'bing')

  assert.equal(formatSearchUrl('https://juejin.cn/search?query={q}', 'Vue 3'), 'https://juejin.cn/search?query=Vue%203')
  assert.equal(formatSearchUrl('https://example.com/s?k=', '测试'), 'https://example.com/s?k=%E6%B5%8B%E8%AF%95')

  assert.equal(resolveSearchEngine('unknown_id', custom).id, 'bing')
  assert.equal(resolveSearchEngine('my_juejin', custom).label, '掘金')

  clearProbeCache()
  const rGoogle = await buildSearchUrl('Strata', 'google', custom)
  assert.equal(rGoogle.engine, 'google')
  assert.equal(rGoogle.url, 'https://www.google.com/search?q=Strata')

  const rCustom = await buildSearchUrl('electron', 'my_juejin', custom)
  assert.equal(rCustom.engine, 'my_juejin')
  assert.equal(rCustom.url, 'https://juejin.cn/search?query=electron')

  const bingIcons = engineIconCandidates(BUILTIN_SEARCH_ENGINES[0])
  assert.equal(bingIcons[0], 'https://www.bing.com/favicon.ico')
  const customIcons = engineIconCandidates(custom[0])
  assert.equal(customIcons[0], 'https://juejin.cn/favicon.ico')
})
