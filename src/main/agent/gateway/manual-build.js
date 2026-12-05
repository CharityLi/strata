// 把「截图 + 说明 + 标注」的步骤数组合成 Word / PPT 操作手册

import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { buildDocx, buildPptx, imageSize } from '../manual.js'
import { annotate } from '../annotate.js'
import { readImage } from './images.js'

export async function buildManual (driver, id, b = {}) {
  const t0 = Date.now()
  // 单张图：优先现截（shot），否则读本地文件（image）；带 annotations 时渲染标注
  const prepImage = async (raw) => {
    if (!raw || typeof raw !== 'object') return null
    let buf = null
    if (raw.shot && typeof raw.shot === 'object') {
      const shot = await driver.screenshot(id, raw.shot.tab || b.tab, Object.assign({ save: true }, raw.shot))
      buf = shot.buffer
    } else {
      buf = await readImage(raw.image)
    }
    if (buf && Array.isArray(raw.annotations) && raw.annotations.length) {
      const sz = imageSize(buf)
      buf = await annotate(buf, raw.annotations, { width: sz.w, height: sz.h, scale: sz.w > 2000 ? 2 : 1 })
    }
    return buf
  }
  const steps = []
  for (const raw of (Array.isArray(b.steps) ? b.steps : [])) {
    if (!raw || typeof raw !== 'object') continue
    const step = { title: raw.title, desc: raw.desc, bullets: raw.bullets, caption: raw.caption }
    const buf = await prepImage(raw)
    if (buf) step.image = buf
    steps.push(step)
  }
  // blocks：结构化排版（封面 / 目录 / 标题 / 段落 / 列表 / 表格 / 提示框 / 图片 / 分页）
  const blocks = []
  for (const raw of (Array.isArray(b.blocks) ? b.blocks : [])) {
    if (!raw || typeof raw !== 'object') continue
    const blk = Object.assign({}, raw)
    if (blk.image || blk.shot) {
      const buf = await prepImage(blk)
      if (buf) blk.image = buf
      else delete blk.image
      delete blk.shot
    }
    if (blk.annotations) delete blk.annotations
    blocks.push(blk)
  }
  const format = String(b.format || 'docx').toLowerCase() === 'pptx' ? 'pptx' : 'docx'
  const meta = { title: b.title, subtitle: b.subtitle, author: b.author, summary: b.summary, date: b.date, steps, blocks }
  const buf = format === 'pptx' ? buildPptx(meta) : buildDocx(meta)
  const dir = b.dir || path.join(app.getPath('downloads'), 'FXK 操作手册')
  fs.mkdirSync(dir, { recursive: true })
  const d = new Date()
  const p2 = (n) => String(n).padStart(2, '0')
  const stamp = p2(d.getFullYear()).slice(2) + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds())
  const out = b.out || path.join(dir, safeFileName(b.title) + '-' + stamp + '.' + format)
  fs.writeFileSync(out, buf)
  const imgCount = steps.filter((x) => x.image).length + blocks.filter((x) => Buffer.isBuffer(x.image)).length
  return { ok: true, path: out, format, steps: steps.length, blocks: blocks.length, images: imgCount, bytes: buf.length, ms: Date.now() - t0 }
}
