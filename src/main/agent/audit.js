import fs from 'node:fs'
import path from 'node:path'

export class Audit {
  constructor(dir) {
    this.dir = dir
    try { fs.mkdirSync(dir, { recursive: true }) } catch {}
  }

  log(entry) {
    const day = new Date().toISOString().slice(0, 10)
    const file = path.join(this.dir, `${day}.jsonl`)
    const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n'
    try { fs.appendFileSync(file, line) } catch (e) { console.error('[audit] failed', e) }
  }

  tail(n = 50) {
    const day = new Date().toISOString().slice(0, 10)
    const file = path.join(this.dir, `${day}.jsonl`)
    try {
      const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
      return lines.slice(-n).map((l) => JSON.parse(l))
    } catch { return [] }
  }
}
