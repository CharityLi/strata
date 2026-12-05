/**
 * 统一的网址/搜索输入识别与内置错误页/起始页 URL 工具。
 * 供主进程（src/main）、壳渲染层（src/ui）共用，避免双端规则漂移。
 */

// 绝不可能是公网网页顶域的常见文件扩展名（用户搜 "config.json" / "app.log" / "vue.js" / "README.md" 时应走搜索而非当域名）
const NON_WEB_FILE_EXTS = new Set([
  'txt', 'log', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'xml', 'ini', 'conf', 'cfg', 'env',
  'csv', 'tsv', 'sql', 'sqlite', 'db', 'md', 'markdown',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pdf',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tiff', 'ico', 'heic', 'svg',
  'mp3', 'mp4', 'm4a', 'mov', 'mkv', 'avi', 'flv', 'wav', 'flac',
  'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'rar', '7z',
  'dmg', 'pkg', 'iso', 'exe', 'msi', 'apk', 'ipa', 'deb', 'rpm',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'scss', 'sass', 'less', 'html', 'htm',
  'vue', 'svelte', 'astro', 'rb', 'go', 'java', 'kt', 'kts', 'swift', 'cpp', 'hpp', 'cs', 'php', 'lua',
  'bat', 'cmd', 'ps1', 'lock', 'bak', 'tmp', 'swp', 'map', 'plist', 'icns', 'pem', 'crt', 'key',
])

// 内网 / 本机 mDNS 顶域：无协议时默认补 http:// 而非 https://
const LOCAL_TLDS = new Set(['local', 'lan', 'internal', 'home', 'arpa', 'localhost'])

function isValidPort (portStr) {
  if (!/^\d{1,5}$/.test(portStr)) return false
  const n = Number(portStr)
  return n >= 1 && n <= 65535
}

function isValidIpv4 (host) {
  const parts = host.split('.')
  if (parts.length !== 4) return false
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return false
    const n = Number(p)
    if (n < 0 || n > 255) return false
  }
  return true
}

function splitHostAndRest (s) {
  const slashIdx = s.search(/[/?#]/)
  const authority = slashIdx === -1 ? s : s.slice(0, slashIdx)
  const rest = slashIdx === -1 ? '' : s.slice(slashIdx)
  return { authority, rest }
}

function parseAuthority (authority) {
  // IPv6: [::1]:8080
  if (authority.startsWith('[')) {
    const m = /^(\[[0-9a-f:]+\])(?::(\d{1,5}))?$/i.exec(authority)
    if (!m) return null
    if (m[2] && !isValidPort(m[2])) return null
    return { host: m[1], port: m[2] || '', isIpv6: true }
  }
  const colonIdx = authority.lastIndexOf(':')
  if (colonIdx !== -1) {
    const host = authority.slice(0, colonIdx)
    const port = authority.slice(colonIdx + 1)
    if (!host || !isValidPort(port)) return null
    return { host, port, isIpv6: false }
  }
  return { host: authority, port: '', isIpv6: false }
}

/**
 * 判断用户输入是否应该当作网址直接打开（否则交给搜索引擎）。
 *
 * 规则：
 *  1. 含任意空白字符一律走搜索；
 *  2. 显式协议（http/https/file/about/view-source）视为网址；
 *  3. localhost / 合法 IPv4 / [IPv6]（可选端口与路径）视为网址；
 *  4. 单标签内网主机名 + 端口（如 nas:5666，要求主机名含字母以排除 12:30 这类时间）视为网址；
 *  5. 域名（至少一个点）：要求 TLD 为 2~24 位字母或 punycode（排除 3.14 / v2.3.7 / gpt-5.4），
 *     且在无端口无路径时排除常见文件扩展名（排除 config.json / app.log / vue.js / README.md）。
 */
export function looksLikeUrl (raw) {
  const s = String(raw || '').trim()
  if (!s || /\s/.test(s)) return false

  if (/^(file|about|view-source):/i.test(s)) return true
  if (/^https?:\/\/[^\s/]+/i.test(s)) return true
  if (/^https?:/i.test(s)) return false

  const { authority, rest } = splitHostAndRest(s)
  if (!authority) return false

  const parsed = parseAuthority(authority)
  if (!parsed || !parsed.host) return false
  const { host, port, isIpv6 } = parsed

  if (isIpv6) return true
  if (/^localhost$/i.test(host)) return true
  if (isValidIpv4(host)) return true

  // 单标签内网主机 + 显式端口（如 nas:5666、nas:8080/login）；排除纯数字如 12:30
  if (!host.includes('.')) {
    return !!port && /[a-z]/i.test(host) && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(host)
  }

  // 多标签域名校验
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(host)) {
    return false
  }
  const labels = host.split('.')
  const tld = labels[labels.length - 1].toLowerCase()
  const validTld = /^[a-z]{2,24}$/.test(tld) || /^xn--[a-z0-9-]{2,}$/.test(tld)
  if (!validTld) return false

  // 无端口且无路径时，过滤常见文件名（config.json / app.log / Strata-2.1.2.dmg / vue.js 等）
  if (!port && !rest && NON_WEB_FILE_EXTS.has(tld)) {
    return false
  }

  return true
}

/**
 * 把已经判定为网址的输入补全为可被 Electron loadURL 加载的完整 URL。
 * 内网主机（localhost / IPv4 / IPv6 / host:port / .local 等）默认补 http://，公网域名补 https://。
 */
export function normalizeInputUrl (raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (/^(https?|file|about|view-source):/i.test(s)) return s

  const { authority } = splitHostAndRest(s)
  const parsed = parseAuthority(authority)
  if (parsed && parsed.host) {
    const h = parsed.host.toLowerCase()
    if (parsed.isIpv6 || h === 'localhost' || isValidIpv4(h)) {
      return 'http://' + s
    }
    if (!h.includes('.') && parsed.port) {
      return 'http://' + s
    }
    const lastLabel = h.split('.').pop() || ''
    if (LOCAL_TLDS.has(lastLabel)) {
      return 'http://' + s
    }
  }
  return 'https://' + s
}

/** 是否为内置起始页 */
export function isInternalNewtabUrl (url) {
  return /^file:.*\/newtab\.html(?:[?#]|$)/i.test(String(url || ''))
}

/** 是否为内置加载失败错误页 */
export function isInternalErrorUrl (url) {
  return /^file:.*\/error\.html(?:[?#]|$)/i.test(String(url || ''))
}

/** 从内置错误页 URL 中还原原始目标网址 */
export function extractErrorTargetUrl (url) {
  const s = String(url || '')
  if (!isInternalErrorUrl(s)) return ''
  try {
    const u = new URL(s)
    return u.searchParams.get('url') || ''
  } catch {
    return ''
  }
}

/** 地址栏显示用 URL：起始页与 about:blank 留空，错误页显示原始失败网址 */
export function displayUrl (url) {
  const s = String(url || '')
  if (!s || s === 'about:blank') return ''
  if (isInternalNewtabUrl(s)) return ''
  if (isInternalErrorUrl(s)) return extractErrorTargetUrl(s)
  return s
}
