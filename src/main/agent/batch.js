/**
 * 批量步骤执行（Phase 3A）
 *
 * 纯 Node 模块：不依赖 electron。所有浏览器能力都通过传入的 driver 调用，
 * 便于用轻量 mock 做单元测试。
 */

import { captureAxSnapshot, extractPageText, resolveAxNodeBox } from './ax-snapshot.js'

const MAX_STEPS = 50
const MAX_SLEEP_MS = 10000

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const str = (v) => (v == null ? '' : String(v))

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function lookup(vars, key) {
  if (!vars || typeof vars !== 'object') return undefined
  if (Object.prototype.hasOwnProperty.call(vars, key)) return vars[key]
  // 支持 a.b 形式的浅层路径，失败时返回 undefined
  let cur = vars
  for (const part of key.split('.')) {
    if (cur == null || typeof cur !== 'object' || !(part in cur)) return undefined
    cur = cur[part]
  }
  return cur
}

/**
 * 递归插值：字符串里的 {{key}} 替换为 vars[key]。
 * 整个字符串恰好是 {{key}} 时保留 vars[key] 的原始类型。
 */
export function interpolate(value, vars) {
  if (typeof value === 'string') {
    const exact = value.match(/^\{\{\s*([^{}]+?)\s*\}\}$/)
    if (exact) {
      const found = lookup(vars, exact[1])
      return found === undefined ? value : found
    }
    return value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (m, key) => {
      const found = lookup(vars, key)
      return found === undefined ? m : str(found)
    })
  }
  if (Array.isArray(value)) return value.map((v) => interpolate(v, vars))
  if (isPlainObject(value)) {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = interpolate(v, vars)
    return out
  }
  return value
}

async function resolveWc(driver, containerId, tabId) {
  const fn = driver?.resolveReady || driver?.resolve
  if (typeof fn !== 'function') throw new Error('driver 缺少 resolveReady/resolve')
  const r = await fn.call(driver, containerId, tabId)
  const wc = r?.wc || r
  if (!wc) throw new Error('webContents 不可用')
  return wc
}

async function jsIn(driver, wc, code, timeout = 12000) {
  if (typeof driver.jsIn === 'function') return await driver.jsIn(wc, code, timeout)
  if (typeof driver.cdp === 'function') {
    const out = await driver.cdp(wc, 'Runtime.evaluate', {
      expression: code,
      returnByValue: true,
      awaitPromise: true,
    })
    return out?.result?.value ?? out?.value ?? null
  }
  throw new Error('driver 缺少 jsIn/cdp 能力')
}

async function jsPage(driver, containerId, tabId, code, timeout = 12000) {
  if (typeof driver.js === 'function') return await driver.js(containerId, tabId, code, timeout)
  const wc = await resolveWc(driver, containerId, tabId)
  return await jsIn(driver, wc, code, timeout)
}

async function boxForTarget(driver, containerId, tabId, target) {
  const raw = str(target).trim()
  if (!raw) return null
  if (/^@\d+$/.test(raw)) {
    const wc = await resolveWc(driver, containerId, tabId)
    return await resolveAxNodeBox(driver, wc, raw)
  }
  const selector = /^e\d+$/.test(raw) ? `[data-fxk-ref="${raw}"]` : raw
  if (typeof driver.querySelectorRect === 'function') {
    const hit = await driver.querySelectorRect(containerId, tabId, selector)
    if (hit) return hit
  }
  return await jsPage(driver, containerId, tabId, `(() => {
    let el = null;
    try { el = document.querySelector(${JSON.stringify(selector)}) } catch (e) {}
    if (!el) return null;
    try { el.scrollIntoView({ block: 'center', inline: 'center' }) } catch (e) {}
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  })()`)
}

async function targetSelector(driver, containerId, tabId, target) {
  const raw = str(target).trim()
  if (!raw) throw new Error('缺少 ref/target')
  if (/^e\d+$/.test(raw)) return `[data-fxk-ref="${raw}"]`
  if (/^@\d+$/.test(raw)) {
    // @N 走后端节点，返回 null 让调用方走 objectId 路径
    return null
  }
  return raw
}

async function callOnBackend(driver, wc, ref, fn, args = []) {
  const key = str(ref).startsWith('@') ? str(ref) : `@${ref}`
  const backendNodeId = wc.__fxkAxRefMap?.get?.(key)
  if (backendNodeId == null) throw new Error(`AX ref not found: ${key}`)
  const resolved = await driver.cdp(wc, 'DOM.resolveNode', { backendNodeId })
  const objectId = resolved?.object?.objectId || resolved?.objectId
  if (!objectId) throw new Error(`AX ref resolve failed: ${key}`)
  return await driver.cdp(wc, 'Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: fn,
    arguments: args.map((value) => ({ value })),
    returnByValue: true,
    awaitPromise: true,
  })
}

async function checkIfExists(driver, containerId, tabId, selector) {
  return !!(await jsPage(driver, containerId, tabId,
    `(() => { try { return !!document.querySelector(${JSON.stringify(String(selector))}) } catch (e) { return false } })()`,
    4000).catch(() => false))
}

const STEP_KIND_LABEL = {
  goto: '打开',
  snapshot: '读取结构',
  text: '提取正文',
  click: '点击',
  fill: '输入',
  press: '按键',
  hover: '悬停',
  scroll: '滚动',
  select: '选择',
  upload: '上传',
  wait: '等待',
  back: '后退',
  forward: '前进',
  reload: '刷新',
  eval: '执行脚本',
  extract: '提取数据',
  sleep: '停留',
  screenshot: '截图',
}

function shortTarget(step) {
  if (!step || typeof step !== 'object') return ''
  const op = str(step.op).trim()
  if (op === 'goto') return str(step.url).replace(/^https?:\/\//i, '').slice(0, 36)
  if (op === 'press') return str(step.key).slice(0, 20)
  if (op === 'wait') return str(step.text || step.selector || step.url || step.ref || '页面就绪').slice(0, 28)
  if (op === 'scroll') return str(step.to || step.ref || step.selector || (step.dy ? `dy=${step.dy}` : '页面')).slice(0, 24)
  if (op === 'sleep') return `${Number(step.ms) || 0}ms`
  if (op === 'snapshot') return step.mode === 'ax' ? '无障碍树' : (step.mode === 'text' ? '正文' : '交互元素')
  if (op === 'text') return '页面正文'
  if (op === 'eval' || op === 'extract') return str(step.saveAs || '页面表达式').slice(0, 24)
  if (op === 'screenshot') return str(step.name || step.selector || '当前视口').slice(0, 24)
  return str(step.title || step.ref || step.target || step.selector || '').slice(0, 28)
}

export function describeBatchStep(step) {
  if (!step || typeof step !== 'object') return ''
  const op = str(step.op).trim()
  const prefix = STEP_KIND_LABEL[op] || op || '操作'
  const tgt = shortTarget(step)
  const val = op === 'fill'
    ? str(step.text ?? step.value ?? '').slice(0, 18)
    : (op === 'select' ? str(step.label ?? step.value ?? '').slice(0, 18) : '')
  return [prefix, tgt, val ? `= ${val}` : ''].filter(Boolean).join(' ').slice(0, 44)
}

async function runStep(driver, containerId, tabId, step, hud = null) {
  const op = str(step.op).trim()
  if (!op) throw new Error('步骤缺少 op')

  switch (op) {
    case 'goto': {
      if (!step.url) throw new Error('goto 缺少 url')
      return await driver.goto(containerId, step.url, tabId, step.timeoutMs || 30000, { hud })
    }

    case 'snapshot': {
      if (step.mode === 'ax') {
        try { await driver._cursor?.(containerId, tabId, null, '无障碍树', 'read', null, hud) } catch {}
        const wc = await resolveWc(driver, containerId, tabId)
        return await captureAxSnapshot(driver, wc, { max: step.max })
      }
      return await driver.snapshot(containerId, tabId, { mode: step.mode, max: step.max, hud })
    }

    case 'text': {
      try { await driver._cursor?.(containerId, tabId, null, '页面正文', 'read', null, hud) } catch {}
      const wc = await resolveWc(driver, containerId, tabId)
      return await extractPageText(driver, wc, { maxChars: step.maxChars })
    }

    case 'click': {
      const target = step.ref || step.target
      if (!target) throw new Error('click 缺少 ref/target')
      return await driver.click(containerId, target, tabId, {
        force: step.force,
        within: step.within,
        verify: step.verify,
        hud,
      })
    }

    case 'fill': {
      const target = step.ref || step.target
      if (!target) throw new Error('fill 缺少 ref/target')
      const text = step.text ?? step.value ?? ''
      return await driver.fill(containerId, target, text, tabId, {
        insertText: step.insertText !== false,
        hud,
      })
    }

    case 'press': {
      if (!step.key) throw new Error('press 缺少 key')
      return await driver.press(containerId, step.key, tabId, { hud })
    }

    case 'hover': {
      const target = step.ref || step.target
      if (!target) throw new Error('hover 缺少 ref/target')
      if (typeof driver.hover === 'function') return await driver.hover(containerId, target, tabId, { hud })
      const wc = await resolveWc(driver, containerId, tabId)
      const box = await boxForTarget(driver, containerId, tabId, target)
      if (!box) throw new Error(`hover 目标未找到: ${target}`)
      try { await driver._cursor?.(containerId, tabId, box, str(target), 'hover', str(target), hud) } catch {}
      const x = Number(box.x) + Number(box.w) / 2
      const y = Number(box.y) + Number(box.h) / 2
      await driver.cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
      return { ok: true, x, y }
    }

    case 'scroll': {
      try { await driver._cursor?.(containerId, tabId, null, shortTarget(step), 'scroll', step.ref || null, hud) } catch {}
      const wc = await resolveWc(driver, containerId, tabId)
      const target = step.ref || step.selector
      if (target) {
        const selector = await targetSelector(driver, containerId, tabId, target)
        if (selector) {
          return await jsPage(driver, containerId, tabId, `(() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return { ok: false, reason: 'not found' };
            el.scrollIntoView({ block: 'center', inline: 'center' });
            return { ok: true, scrollX: window.scrollX, scrollY: window.scrollY };
          })()`)
        }
        const box = await resolveAxNodeBox(driver, wc, target)
        const delta = Number(box.y) + Number(box.h) / 2 - 200
        return await jsPage(driver, containerId, tabId,
          `(() => { window.scrollTo({ top: Math.max(0, window.scrollY + ${Number(delta) || 0}) }); return { ok: true, scrollX: window.scrollX, scrollY: window.scrollY } })()`)
      }
      const to = str(step.to).toLowerCase()
      const x = Number(step.x)
      const y = Number(step.y)
      const dx = Number(step.dx)
      const dy = Number(step.dy)
      return await jsPage(driver, containerId, tabId, `(() => {
        const to = ${JSON.stringify(to)};
        if (to === 'bottom') window.scrollTo({ top: document.documentElement.scrollHeight });
        else if (to === 'top') window.scrollTo({ top: 0 });
        else if (${Number.isFinite(x)} || ${Number.isFinite(y)}) {
          window.scrollTo({
            left: ${Number.isFinite(x) ? x : 'window.scrollX'},
            top: ${Number.isFinite(y) ? y : 'window.scrollY'},
          });
        } else {
          window.scrollBy({ left: ${Number.isFinite(dx) ? dx : 0}, top: ${Number.isFinite(dy) ? dy : 0} });
        }
        return { ok: true, scrollX: window.scrollX, scrollY: window.scrollY };
      })()`)
    }

    case 'select': {
      const target = step.ref || step.target
      if (!target) throw new Error('select 缺少 ref/target')
      if (typeof driver.select === 'function') {
        return await driver.select(containerId, target, tabId, { value: step.value, label: step.label, hud })
      }
      try { await driver._cursor?.(containerId, tabId, null, str(target), 'select', str(target), hud) } catch {}
      const wc = await resolveWc(driver, containerId, tabId)
      const selector = await targetSelector(driver, containerId, tabId, target)
      const fn = `function(value, label) {
        const el = this;
        if (!el) return { ok: false, reason: 'not found' };
        if (String(el.tagName).toUpperCase() !== 'SELECT') return { ok: false, reason: 'not a select' };
        let idx = -1;
        for (let i = 0; i < el.options.length; i++) {
          const o = el.options[i];
          if (label != null && String(o.textContent || '').trim() === String(label)) { idx = i; break }
          if (value != null && String(o.value) === String(value)) { idx = i; break }
        }
        if (idx < 0) return { ok: false, reason: 'option not found' };
        el.selectedIndex = idx;
        try { el.dispatchEvent(new Event('input', { bubbles: true })) } catch (e) {}
        try { el.dispatchEvent(new Event('change', { bubbles: true })) } catch (e) {}
        return { ok: true, value: el.value, label: String(el.options[idx].textContent || '').trim() };
      }`
      let out
      if (selector) {
        out = await jsPage(driver, containerId, tabId, `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return { ok: false, reason: 'not found' };
          return (${fn}).call(el, ${JSON.stringify(step.value ?? null)}, ${JSON.stringify(step.label ?? null)});
        })()`)
      } else {
        const r = await callOnBackend(driver, wc, target, fn, [step.value ?? null, step.label ?? null])
        out = r?.result?.value
      }
      if (!out?.ok) throw new Error(`select failed: ${out?.reason || 'unknown'}`)
      return out
    }

    case 'upload': {
      const target = step.ref || step.selector
      if (!target) throw new Error('upload 缺少 ref/selector')
      const files = Array.isArray(step.files) ? step.files.map(String) : [String(step.files || '')].filter(Boolean)
      if (!files.length) throw new Error('upload 缺少 files')
      if (typeof driver.upload === 'function') return await driver.upload(containerId, target, tabId, files, { hud })
      try { await driver._cursor?.(containerId, tabId, null, str(target), 'upload', str(target), hud) } catch {}
      const wc = await resolveWc(driver, containerId, tabId)
      const raw = str(target).trim()
      if (/^@\d+$/.test(raw)) {
        const backendNodeId = wc.__fxkAxRefMap?.get?.(raw)
        if (backendNodeId == null) throw new Error(`AX ref not found: ${raw}`)
        await driver.cdp(wc, 'DOM.setFileInputFiles', { files, backendNodeId })
      } else {
        const selector = /^e\d+$/.test(raw) ? `[data-fxk-ref="${raw}"]` : raw
        const doc = await driver.cdp(wc, 'DOM.getDocument', { depth: 0 })
        const rootId = doc?.root?.nodeId
        if (rootId == null) throw new Error('DOM.getDocument 失败')
        const q = await driver.cdp(wc, 'DOM.querySelector', { nodeId: rootId, selector })
        if (!q?.nodeId) throw new Error(`upload 目标未找到: ${selector}`)
        await driver.cdp(wc, 'DOM.setFileInputFiles', { files, nodeId: q.nodeId })
      }
      return { ok: true, files }
    }

    case 'wait': {
      const r = await driver.waitFor(containerId, {
        text: step.text,
        selector: step.selector,
        url: step.url,
        ref: step.ref,
        timeoutMs: step.timeoutMs,
      }, tabId, { hud })
      if (r && r.ok === false) throw new Error(`wait timeout: ${r.reason || 'timeout'}`)
      return r
    }

    case 'back':
    case 'forward':
    case 'reload': {
      try { await driver._cursor?.(containerId, tabId, null, STEP_KIND_LABEL[op] || op, op, null, hud) } catch {}
      const wc = await resolveWc(driver, containerId, tabId)
      if (op === 'reload') {
        const r = wc.reload?.()
        if (r && typeof r.then === 'function') await r
      } else {
        const history = wc.navigationHistory
        const fn = op === 'back' ? history?.goBack : history?.goForward
        let r
        if (typeof fn === 'function') r = fn.call(history)
        else if (op === 'back' && typeof wc.goBack === 'function') r = wc.goBack()
        else if (op === 'forward' && typeof wc.goForward === 'function') r = wc.goForward()
        else throw new Error(`当前 webContents 不支持 ${op}`)
        if (r && typeof r.then === 'function') await r
      }
      return { ok: true, url: wc.getURL?.() || '' }
    }

    case 'eval':
    case 'extract': {
      const code = step.code ?? step.expr
      if (code == null) throw new Error(`${op} 缺少 code/expr`)
      try { await driver._cursor?.(containerId, tabId, null, shortTarget(step), 'eval', null, hud) } catch {}
      return await jsPage(driver, containerId, tabId, String(code))
    }

    case 'sleep': {
      const ms = Math.min(MAX_SLEEP_MS, Math.max(0, Number(step.ms) || 0))
      try { await driver._cursor?.(containerId, tabId, null, `${ms}ms`, 'sleep', null, hud) } catch {}
      await sleep(ms)
      return { ok: true, ms }
    }

    case 'screenshot': {
      return await driver.screenshot(containerId, tabId, {
        full: step.full,
        selector: step.selector,
        name: step.name,
      })
    }

    default:
      throw new Error(`未知步骤 op: ${op}`)
  }
}

/**
 * 顺序执行批量步骤。
 * @param {{goto:Function, snapshot:Function, click:Function, fill:Function, press:Function,
 *          waitFor:Function, screenshot:Function, resolveReady?:Function, cdp?:Function, js?:Function}} driver
 * @param {string} containerId
 * @param {string} tabId
 * @param {{steps?: Array, stopOnError?: boolean, vars?: object}} opts
 */
export async function runBatch(driver, containerId, tabId, {
  steps = [],
  stopOnError = true,
  vars: initVars = {},
} = {}) {
  const started = Date.now()
  const vars = { ...(initVars || {}) }
  const results = []
  const list = Array.isArray(steps) ? steps.slice(0, MAX_STEPS) : []
  let hadError = false

  for (let i = 0; i < list.length; i++) {
    const raw = list[i] || {}
    const step = interpolate(raw, vars)
    const op = str(step.op)

    try {
      if (step.ifExists) {
        const exists = await checkIfExists(driver, containerId, tabId, step.ifExists)
        if (!exists) {
          results.push({ op, ok: true, skipped: true, reason: 'ifExists not found', ifExists: step.ifExists })
          continue
        }
      }

      const upcoming = list
        .slice(i + 1, i + 5)
        .map((s) => describeBatchStep(interpolate(s || {}, vars)))
        .filter(Boolean)
      const stepHud = {
        title: step.title || shortTarget(step),
        value: op === 'fill'
          ? str(step.text ?? step.value ?? '').slice(0, 34)
          : (op === 'select' ? str(step.label ?? step.value ?? '').slice(0, 34) : ''),
        next: upcoming,
        stepIndex: i + 1,
        stepTotal: list.length,
      }

      const result = await runStep(driver, containerId, tabId, step, stepHud)
      if (step.saveAs) vars[step.saveAs] = result
      results.push({ op, ok: true, result })
    } catch (e) {
      hadError = true
      const message = str(e?.message || e)
      results.push({ op, ok: false, error: message })
      if (stopOnError !== false) {
        return {
          ok: false,
          failedStep: i,
          error: message,
          elapsedMs: Date.now() - started,
          steps: results,
          vars,
        }
      }
    }
  }

  return {
    ok: !hadError,
    elapsedMs: Date.now() - started,
    steps: results,
    vars,
  }
}
