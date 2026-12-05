/**
 * AX 快照（Phase 3A）
 *
 * 纯 Node 模块：不依赖 electron，便于单元测试直接 import。
 * 输入为 CDP `Accessibility.getFullAXTree` 的 nodes，输出带 @N 引用的精简结构。
 */

export const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option',
  'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'slider', 'spinbutton', 'treeitem',
])

export const STRUCTURAL_ROLES = new Set([
  'heading', 'navigation', 'main', 'dialog', 'alertdialog', 'alert', 'status',
  'img', 'table', 'row',
])

const NAME_MAX = 100
const VALUE_MAX = 120

const str = (v) => (v == null ? '' : String(v))
const truncate = (v, n) => (str(v).length > n ? str(v).slice(0, n) : str(v))

function roleOf(node) {
  return str(node?.role?.value || node?.role || '').trim()
}

function nameOf(node) {
  return str(node?.name?.value ?? node?.name ?? '').trim()
}

function valueOf(node) {
  const v = node?.value?.value ?? node?.value
  return v == null ? '' : str(v)
}

function propValue(node, name) {
  const props = Array.isArray(node?.properties) ? node.properties : []
  for (const p of props) {
    if (p && p.name === name) return p.value?.value
  }
  return undefined
}

function boolProp(node, name) {
  const v = propValue(node, name)
  return v === true || v === 'true'
}

function checkedProp(node) {
  const v = propValue(node, 'checked')
  if (v === 'mixed') return 'mixed'
  if (v === true || v === 'true') return true
  return false
}

/** 从 parentId 链推导深度，缺父节点或成环时安全退出。 */
function makeDepthLookup(nodes) {
  const byId = new Map()
  for (const n of nodes) {
    if (n && n.nodeId != null) byId.set(n.nodeId, n)
  }
  const cache = new Map()
  return (node) => {
    if (!node || node.nodeId == null) return 0
    if (cache.has(node.nodeId)) return cache.get(node.nodeId)
    let depth = 0
    let cur = node
    const seen = new Set([node.nodeId])
    while (cur && cur.parentId != null && byId.has(cur.parentId) && !seen.has(cur.parentId)) {
      seen.add(cur.parentId)
      depth++
      cur = byId.get(cur.parentId)
    }
    cache.set(node.nodeId, depth)
    return depth
  }
}

/**
 * 把 AX 树压成可操作的精简列表。
 * @param {Array} nodes CDP Accessibility.getFullAXTree 的 nodes
 * @param {{max?: number, includeStructural?: boolean}} opts
 * @returns {{elements: Array, refMap: Map<string, number>, truncated: boolean}}
 */
export function buildAxSnapshot(nodes, { max = 250, includeStructural = true } = {}) {
  const list = Array.isArray(nodes) ? nodes : []
  const limit = Number.isFinite(Number(max)) ? Math.max(0, Math.floor(Number(max))) : 250
  const depthOf = makeDepthLookup(list)

  const candidates = []
  for (const node of list) {
    if (!node || node.ignored === true) continue
    const role = roleOf(node)
    if (!role) continue
    const name = nameOf(node)
    const interactive = INTERACTIVE_ROLES.has(role)
    const structural = STRUCTURAL_ROLES.has(role)
    if (!interactive && !structural) continue
    if (structural && !includeStructural) continue
    // 无名称且非输入控件的节点没有操作/阅读价值
    if (!name && !interactive) continue
    candidates.push({ node, role, name, interactive })
  }

  const truncated = candidates.length > limit
  const kept = candidates.slice(0, limit)
  const elements = []
  const refMap = new Map()

  kept.forEach(({ node, role, name }, i) => {
    const ref = `@${i + 1}`
    const backendDOMNodeId = node.backendDOMNodeId ?? null
    const el = {
      ref,
      role,
      name: truncate(name, NAME_MAX),
      value: truncate(valueOf(node), VALUE_MAX),
      disabled: boolProp(node, 'disabled'),
      checked: checkedProp(node),
      focused: boolProp(node, 'focused'),
      backendDOMNodeId,
      depth: depthOf(node),
    }
    elements.push(el)
    if (backendDOMNodeId != null) refMap.set(ref, backendDOMNodeId)
  })

  return { elements, refMap, truncated }
}

const cleanText = (v) => str(v).replace(/\s+/g, ' ').trim()
const quote = (v) => `"${cleanText(v).replace(/"/g, '\\"')}"`

/**
 * 极简高信噪比文本格式。
 * @param {{elements?: Array, truncated?: boolean}} data
 * @param {{containerName?: string, title?: string, url?: string}} meta
 */
export function formatAxSnapshot(data, meta = {}) {
  const elements = Array.isArray(data?.elements) ? data.elements : []
  const title = cleanText(meta.title ?? data?.title ?? '')
  const container = cleanText(meta.containerName ?? meta.container ?? '')
  const url = str(meta.url ?? data?.url ?? '').trim()
  const head = container ? `[${container}]${title ? ` ${title}` : ''}` : title

  const lines = []
  if (head) lines.push(head)
  if (url) lines.push(`url: ${url}`)
  lines.push('---')

  for (const el of elements) {
    const ref = str(el.ref).padEnd(6)
    const role = str(el.role).padEnd(11)
    let line = `${ref}${role}${quote(el.name)}`
    if (str(el.value).length) line += ` value=${quote(el.value)}`
    lines.push(line)
  }
  return lines.join('\n')
}

/**
 * 抓取当前页面的 AX 快照，并把引用表缓存到 wc 上供后续点击/填写解析。
 * @param {{cdp: Function}} driver
 * @param {object} wc webContents
 * @param {{max?: number, includeStructural?: boolean}} opts
 */
export async function captureAxSnapshot(driver, wc, opts = {}) {
  const res = await driver.cdp(wc, 'Accessibility.getFullAXTree', {})
  const nodes = Array.isArray(res?.nodes) ? res.nodes : []
  const data = buildAxSnapshot(nodes, opts)

  let url = ''
  let title = ''
  try { url = wc?.getURL?.() || '' } catch {}
  try { title = wc?.getTitle?.() || '' } catch {}
  try { wc.__fxkAxRefMap = data.refMap } catch {}

  return { url, title, mode: 'ax', elements: data.elements, truncated: data.truncated }
}

const normalizeRef = (ref) => {
  const s = str(ref).trim()
  return s.startsWith('@') ? s : `@${s}`
}

function boxFromQuad(quad) {
  if (!Array.isArray(quad) || quad.length < 8) return null
  const xs = [Number(quad[0]), Number(quad[2]), Number(quad[4]), Number(quad[6])]
  const ys = [Number(quad[1]), Number(quad[3]), Number(quad[5]), Number(quad[7])]
  if (xs.some((n) => !Number.isFinite(n)) || ys.some((n) => !Number.isFinite(n))) return null
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  const w = Math.max(...xs) - x
  const h = Math.max(...ys) - y
  return { x, y, w, h }
}

/**
 * 通过 @N 引用取元素视口坐标。
 * 优先 DOM.getBoxModel；失败时 DOM.resolveNode + getBoundingClientRect 兜底。
 */
export async function resolveAxNodeBox(driver, wc, ref) {
  const key = normalizeRef(ref)
  const map = wc?.__fxkAxRefMap
  const backendNodeId = map && typeof map.get === 'function' ? map.get(key) : map?.[key]
  if (backendNodeId == null) {
    throw new Error(`AX ref not found: ${key}（请重新 snapshot）`)
  }

  try {
    await driver.cdp(wc, 'DOM.scrollIntoViewIfNeeded', { backendNodeId })
  } catch {}

  try {
    const model = await driver.cdp(wc, 'DOM.getBoxModel', { backendNodeId })
    const box = boxFromQuad(model?.model?.content) || boxFromQuad(model?.model?.border)
    if (box) return { ...box, backendNodeId }
  } catch {}

  // 兜底：把后端节点解析成 JS 对象再量 getBoundingClientRect()
  const resolved = await driver.cdp(wc, 'DOM.resolveNode', { backendNodeId })
  const objectId = resolved?.object?.objectId || resolved?.objectId
  if (!objectId) throw new Error(`AX ref resolve failed: ${key}`)

  const out = await driver.cdp(wc, 'Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: 'function(){const r=this.getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height}}',
    returnByValue: true,
  })
  const value = out?.result?.value
  if (!value || !Number.isFinite(Number(value.x))) {
    throw new Error(`AX ref box unavailable: ${key}`)
  }
  return {
    x: Number(value.x),
    y: Number(value.y),
    w: Number(value.w),
    h: Number(value.h),
    backendNodeId,
  }
}

const EXTRACT_JS = (maxChars) => `(() => {
  const limit = ${JSON.stringify(Number(maxChars) || 12000)};
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) !== 0;
  };
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const clone = document.body ? document.body.cloneNode(true) : null;
  if (clone) {
    clone.querySelectorAll('script,style,noscript,svg,template').forEach((e) => e.remove());
  }
  let text = clone ? String(clone.innerText || clone.textContent || '') : '';
  text = text.replace(/\\r/g, '')
    .replace(/[ \\t]+\\n/g, '\\n')
    .replace(/\\n{3,}/g, '\\n\\n')
    .trim()
    .slice(0, limit);

  const headings = [];
  document.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((el) => {
    if (headings.length >= 40 || !visible(el)) return;
    const t = clean(el.innerText || el.textContent);
    if (t) headings.push(t.slice(0, 160));
  });

  const links = [];
  document.querySelectorAll('a[href]').forEach((el) => {
    if (links.length >= 40 || !visible(el)) return;
    const t = clean(el.innerText || el.textContent || el.getAttribute('aria-label'));
    if (!t) return;
    links.push({ text: t.slice(0, 160), href: String(el.href || el.getAttribute('href') || '') });
  });

  return {
    url: String(location.href || ''),
    title: String(document.title || ''),
    text,
    headings,
    links,
  };
})()`

/**
 * 页面正文的轻量提取（不拉整棵 DOM / 不截图）。
 */
export async function extractPageText(driver, wc, { maxChars = 12000 } = {}) {
  const code = EXTRACT_JS(maxChars)
  if (typeof driver?.jsIn === 'function') {
    return await driver.jsIn(wc, code, 15000)
  }
  if (typeof driver?.cdp === 'function') {
    const out = await driver.cdp(wc, 'Runtime.evaluate', {
      expression: code,
      returnByValue: true,
      awaitPromise: true,
    })
    return out?.result?.value ?? out?.value ?? null
  }
  throw new Error('extractPageText: driver 缺少 jsIn/cdp 能力')
}
