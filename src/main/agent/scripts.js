import fs from 'node:fs'
import path from 'node:path'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 把 {{name}} 换成参数值 */
function fill(tpl, args) {
  if (typeof tpl !== 'string') return tpl
  return tpl.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_, k) => (args && args[k] !== undefined ? String(args[k]) : ''))
}

export class ScriptStore {
  constructor(file) {
    this.file = file
    this.data = { scripts: {} }
    try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
    if (!this.data.scripts) this.data.scripts = {}
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2))
    } catch (e) { console.error('[scripts] save failed', e) }
  }

  list() {
    return Object.values(this.data.scripts).map((s) => ({
      name: s.name, title: s.title || '', steps: s.steps.length,
      params: s.params || [], runs: s.runs || 0, lastRun: s.lastRun || null,
    }))
  }

  get(name) { return this.data.scripts[name] || null }

  put(script) {
    this.data.scripts[script.name] = { ...script, updatedAt: Date.now() }
    this.save()
  }

  remove(name) {
    if (this.data.scripts[name]) { delete this.data.scripts[name]; this.save(); return true }
    return false
  }

  markRun(name) {
    const s = this.data.scripts[name]
    if (!s) return
    s.runs = (s.runs || 0) + 1
    s.lastRun = Date.now()
    this.save()
  }
}

/** 从"最近操作"生成剧本：把连续的同页面操作打包 */
export function scriptFromOps(name, ops) {
  const steps = []
  for (const op of ops) {
    if (op.op === 'click') steps.push({ op: 'click', target: op.target })
    else if (op.op === 'fill') steps.push({ op: 'fill', target: op.target, value: op.value ?? '' })
    else if (op.op === 'press') steps.push({ op: 'press', key: op.target })
    else if (op.op === 'wait') steps.push({ op: 'wait', text: op.target })
  }
  // 参数：把所有 fill 的值抽成 {{p1}}...{{pN}} 太粗暴，这里保留原值，调用时可覆盖
  return { name, title: name, steps, params: [], createdAt: Date.now() }
}

/** 执行剧本 */
export async function runScript({ driver, store, containerId, name, args = {}, onStep }) {
  const script = store.get(name)
  if (!script) throw new Error(`剧本不存在: ${name}`)
  const results = []
  for (let i = 0; i < script.steps.length; i++) {
    const step = script.steps[i]
    const target = fill(step.target ?? step.text ?? '', args)
    const value = fill(step.value ?? '', args)
    let r
    if (step.op === 'click') {
      r = await driver.click(containerId, target)
    } else if (step.op === 'fill') {
      r = await driver.fill(containerId, target, value)
    } else if (step.op === 'press') {
      r = await driver.press(containerId, fill(step.key ?? target, args))
    } else if (step.op === 'wait') {
      r = await driver.waitFor(containerId, { text: target, timeoutMs: step.timeoutMs || 20000 })
    } else if (step.op === 'sleep') {
      await sleep(step.ms || 500)
      r = { ok: true, sleep: step.ms || 500 }
    } else {
      throw new Error(`未知步骤类型: ${step.op}`)
    }
    results.push({ step: i + 1, op: step.op, target, ok: r?.ok !== false, detail: r })
    onStep?.(i + 1, step, r)
  }
  store.markRun(name)
  return results
}
