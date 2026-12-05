// 操作手册生成：手写 OOXML（docx / pptx），不依赖第三方库
import fs from 'node:fs'
import path from 'node:path'
import { makeZip } from './zip.js'

const TW = 635 // 1 twip = 635 EMU
const PAGE_W = 11906
const PAGE_H = 16838
const MARGIN = 1134
const CONTENT_W_TW = PAGE_W - MARGIN * 2

function esc (s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escXmlText (s) {
  return esc(String(s == null ? '' : s).replace(/\r\n/g, '\n'))
}

// PNG / JPEG 尺寸
export function imageSize (buf) {
  try {
    if (buf[0] === 0x89 && buf[1] === 0x50) {
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), type: 'png' }
    }
    if (buf[0] === 0xFF && buf[1] === 0xD8) {
      let i = 2
      while (i < buf.length) {
        if (buf[i] !== 0xFF) { i++; continue }
        const m = buf[i + 1]
        if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
          return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5), type: 'jpeg' }
        }
        i += 2 + buf.readUInt16BE(i + 2)
      }
    }
  } catch { /* ignore */ }
  return { w: 1200, h: 800, type: 'png' }
}

// 图片像素按 96dpi 折算成 EMU（1px = 9525EMU），再缩放到给定框内，不放大以免糊
const EMU_PX = 9525
function fitBox (w, h, maxW, maxH, maxUpscale = 1) {
  const r = Math.min(maxW / w, maxH / h, maxUpscale)
  return { cx: Math.round(w * r), cy: Math.round(h * r) }
}

/* ---------------- docx ---------------- */

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'

const FONT = '<w:rFonts w:ascii="Helvetica Neue" w:hAnsi="Helvetica Neue" w:eastAsia="PingFang SC" w:cs="Helvetica Neue"/>'

function run (text, o = {}) {
  const sz = o.sz || 21
  const rpr = [
    FONT,
    o.b ? '<w:b/>' : '',
    o.i ? '<w:i/>' : '',
    o.color ? '<w:color w:val="' + o.color + '"/>' : '',
    '<w:sz w:val="' + sz + '"/><w:szCs w:val="' + sz + '"/>'
  ].join('')
  const parts = String(text == null ? '' : text).split('\n')
  const body = parts.map((line, i) => (i ? '<w:br/>' : '') + '<w:t xml:space="preserve">' + escXmlText(line) + '</w:t>').join('')
  return '<w:r><w:rPr>' + rpr + '</w:rPr>' + body + '</w:r>'
}

function para (inner, o = {}) {
  const ppr = [
    o.align ? '<w:jc w:val="' + o.align + '"/>' : '',
    '<w:spacing w:before="' + (o.before == null ? 0 : o.before) + '" w:after="' + (o.after == null ? 60 : o.after) + '"' +
      (o.line ? ' w:line="' + o.line + '" w:lineRule="auto"' : '') + '/>',
    o.keepNext ? '<w:keepNext/>' : '',
    o.indent ? '<w:ind w:left="' + o.indent + '"/>' : '',
    (function () {
      const b = []
      if (o.borderLeft) b.push('<w:left w:val="single" w:sz="18" w:space="8" w:color="' + o.borderLeft + '"/>')
      if (o.borderBottom) b.push('<w:bottom w:val="single" w:sz="6" w:space="6" w:color="D0D5DD"/>')
      return b.length ? '<w:pBdr>' + b.join('') + '</w:pBdr>' : ''
    })(),
    o.shade ? '<w:shd w:val="clear" w:color="auto" w:fill="' + o.shade + '"/>' : ''
  ].join('')
  return '<w:p><w:pPr>' + ppr + '</w:pPr>' + inner + '</w:p>'
}

function imagePara (relId, cx, cy, id) {
  const draw = '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
    '<wp:extent cx="' + cx + '" cy="' + cy + '"/>' +
    '<wp:effectExtent l="0" t="0" r="0" b="0"/>' +
    '<wp:docPr id="' + id + '" name="Picture ' + id + '"/>' +
    '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic><pic:nvPicPr><pic:cNvPr id="' + id + '" name="image' + id + '.png"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="' + relId + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
    '<a:ln w="9525"><a:solidFill><a:srgbClr val="D8DEE9"/></a:solidFill></a:ln></pic:spPr></pic:pic>' +
    '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
  return '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="80" w:after="80"/></w:pPr>' + draw + '</w:p>'
}

/* ---------------- 结构化块（手册 2.0） ---------------- */

function tableXml (head, rows, widths, o) {
  o = o || {}
  const n = Math.max((head || []).length, ...(rows || []).map(r => (r || []).length), 1)
  let ratios = (widths && widths.length === n) ? widths : new Array(n).fill(1 / n)
  const tot = ratios.reduce((a, b) => a + b, 0) || 1
  const cols = ratios.map(r => Math.floor(CONTENT_W_TW * r / tot))
  const bd = c => '<w:' + c + ' w:val="single" w:sz="4" w:space="0" w:color="D5DAE2"/>'
  const tblPr = '<w:tblPr><w:tblW w:w="' + CONTENT_W_TW + '" w:type="dxa"/>' +
    '<w:tblBorders>' + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(bd).join('') + '</w:tblBorders>' +
    '<w:tblLayout w:type="fixed"/>' +
    '<w:tblCellMar><w:top w:w="70" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="70" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>'
  const cell = (txt, w, c) => {
    c = c || {}
    return '<w:tc><w:tcPr><w:tcW w:w="' + w + '" w:type="dxa"/>' +
      (c.shade ? '<w:shd w:val="clear" w:color="auto" w:fill="' + c.shade + '"/>' : '') +
      '<w:vAlign w:val="center"/></w:tcPr>' +
      para(run(String(txt == null ? '' : txt), { sz: c.sz || 19, b: !!c.b, color: c.color || '374151' }), { before: 0, after: 0, line: 260 }) + '</w:tc>'
  }
  let xml = '<w:tbl>' + tblPr + '<w:tblGrid>' + cols.map(w => '<w:gridCol w:w="' + w + '"/>').join('') + '</w:tblGrid>'
  if (head && head.length) {
    xml += '<w:tr><w:trPr><w:tblHeader/></w:trPr>' +
      head.map((h, i) => cell(h, cols[i], { b: true, shade: o.headShade || 'EEF2F7', sz: 19, color: '111827' })).join('') + '</w:tr>'
  }
  for (const r of (rows || [])) {
    xml += '<w:tr>' + cols.map((w, i) => cell((r || [])[i], w, { sz: o.sz || 19 })).join('') + '</w:tr>'
  }
  return xml + '</w:tbl>' + para('', { before: 0, after: 40 })
}

function blockImage (b, media) {
  let buf = null
  if (Buffer.isBuffer(b.image)) buf = b.image
  else if (typeof b.image === 'string' && fs.existsSync(b.image)) buf = fs.readFileSync(b.image)
  if (!buf) return null
  const size = imageSize(buf)
  const maxW = CONTENT_W_TW * TW * (b.width || 1)
  const box = fitBox(size.w * EMU_PX, size.h * EMU_PX, maxW, (b.maxH || 9200) * TW)
  media.push({ buf, size })
  const relId = 'rId' + (100 + media.length)
  return { xml: imagePara(relId, box.cx, box.cy, media.length), w: box.cx, h: box.cy }
}

const PAGE_BREAK = '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r/></w:p>'

function renderBlocks (blocks, media) {
  const out = []
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue
    const t = String(b.type || 'p')
    if (t === 'cover') {
      out.push(para('', { before: b.top == null ? 1800 : b.top }))
      if (b.brand) out.push(para(run(b.brand, { sz: 20, color: '2563EB' }), { align: 'center', after: 240 }))
      out.push(para(run(b.title || '', { sz: 60, b: true, color: '0F172A' }), { align: 'center', after: 220, line: 320 }))
      if (b.subtitle) {
        String(b.subtitle).split('\n').forEach(line => out.push(para(run(line, { sz: 24, color: '475569' }), { align: 'center', after: 80, line: 320 })))
      }
      out.push(para('', { before: 260, after: 200, borderBottom: true }))
      for (const m of (b.meta || [])) out.push(para(run(String(m), { sz: 20, color: '64748B' }), { align: 'center', after: 90 }))
      out.push(PAGE_BREAK)
    } else if (t === 'toc') {
      out.push(para(run(b.title || '目　录', { sz: 34, b: true, color: '0F172A' }), { align: 'center', before: 240, after: 320, borderBottom: true }))
      for (const it of (b.items || [])) {
        const lvl = it.lvl || 1
        const line = (it.no ? it.no + '　' : '') + (it.text || '')
        out.push(para(run(line, { sz: lvl === 1 ? 23 : 20, b: lvl === 1, color: lvl === 1 ? '111827' : '4B5563' }),
          { indent: lvl === 1 ? 240 : 720, after: 110, line: 300 }))
      }
      out.push(PAGE_BREAK)
    } else if (t === 'h1') {
      out.push(para(run(b.text || '', { sz: 32, b: true, color: '0F172A' }), { before: b.before == null ? 420 : b.before, after: 150, borderBottom: true, keepNext: true }))
    } else if (t === 'h2') {
      out.push(para(run(b.text || '', { sz: 26, b: true, color: '1F2937' }), { before: 300, after: 110, keepNext: true }))
    } else if (t === 'h3') {
      out.push(para(run(b.text || '', { sz: 22, b: true, color: '334155' }), { before: 220, after: 90, keepNext: true }))
    } else if (t === 'p') {
      out.push(para(run(b.text || '', { sz: b.sz || 21, color: b.color || '374151', b: !!b.b }), { line: 330, after: b.after == null ? 130 : b.after, indent: b.indent, align: b.align }))
    } else if (t === 'list') {
      (b.items || []).forEach((it, i) => {
        const ordered = b.ordered
        const mark = ordered ? (i + 1) + '. ' : '· '
        out.push(para(run(mark + it, { sz: 21, color: '374151' }), { indent: (b.indent || 0) + 360, after: 60, line: 320 }))
      })
      out.push(para('', { before: 0, after: 60 }))
    } else if (t === 'table') {
      out.push(tableXml(b.head, b.rows, b.widths, b))
      out.push(para('', { before: 0, after: 60 }))
    } else if (t === 'note') {
      const color = b.color || '2F6FED'
      const bg = b.bg || 'F5F8FF'
      out.push(para(run(b.title || '注意事项', { sz: 21, b: true, color }), { before: 160, after: 40, shade: bg, indent: 140, borderLeft: color, line: 300 }))
      const lines = b.text ? [b.text] : (b.bullets || [])
      lines.forEach((ln, i) => {
        out.push(para(run((b.text ? '' : '· ') + ln, { sz: 20, color: '334155' }),
          { after: i === lines.length - 1 ? 180 : 40, shade: bg, indent: 140, borderLeft: color, line: 300 }))
      })
    } else if (t === 'image') {
      const r = blockImage(b, media)
      if (r) {
        out.push(r.xml)
        if (b.caption) out.push(para(run(b.caption, { sz: 18, color: '6B7280' }), { align: 'center', after: 200 }))
      }
    } else if (t === 'pagebreak') {
      out.push(PAGE_BREAK)
    } else if (t === 'spacer') {
      out.push(para('', { before: b.h || 200 }))
    } else if (b.text) {
      out.push(para(run(b.text, { sz: 21, color: '374151' }), { line: 330, after: 120 }))
    }
  }
  return out
}

/**
 * steps: [{ title, desc, bullets, caption, image: Buffer | path }]
 */
export function buildDocx (opt = {}) {
  const title = opt.title || '操作手册'
  const subtitle = opt.subtitle || ''
  const author = opt.author || 'Fx Browser'
  const date = opt.date || new Date().toISOString().slice(0, 10)
  const steps = Array.isArray(opt.steps) ? opt.steps : []

  const media = []
  const body = []

  const blocks = Array.isArray(opt.blocks) && opt.blocks.length ? opt.blocks : null
  if (blocks) {
    body.push(...renderBlocks(blocks, media))
  } else {
  body.push(para(run(title, { sz: 40, b: true, color: '111827' }), { align: 'center', before: 600, after: 120 }))
  if (subtitle) body.push(para(run(subtitle, { sz: 22, color: '4B5563' }), { align: 'center', after: 120 }))
  body.push(para(run(date + '　·　' + author, { sz: 18, color: '9CA3AF' }), { align: 'center', after: 240, borderBottom: true }))

  if (opt.summary) {
    body.push(para(run('说明', { sz: 24, b: true, color: '1F2937' }), { before: 240, after: 80, keepNext: true }))
    body.push(para(run(opt.summary, { sz: 21, color: '374151' }), { line: 320, after: 160 }))
  }

  steps.forEach((s, i) => {
    const label = (i + 1) + '. ' + (s.title || ('步骤 ' + (i + 1)))
    body.push(para(run(label, { sz: 28, b: true, color: '111827' }), { before: 320, after: 100, keepNext: true }))
    if (s.desc) body.push(para(run(s.desc, { sz: 21, color: '374151' }), { line: 320, after: 100 }))
    if (Array.isArray(s.bullets) && s.bullets.length) {
      s.bullets.forEach(b => body.push(para(run('· ' + b, { sz: 21, color: '374151' }), { indent: 360, after: 40, line: 300 })))
    }
    if (s.image) {
      let buf = null
      if (Buffer.isBuffer(s.image)) buf = s.image
      else if (typeof s.image === 'string' && fs.existsSync(s.image)) buf = fs.readFileSync(s.image)
      if (buf) {
        const size = imageSize(buf)
        const box = fitBox(size.w * EMU_PX, size.h * EMU_PX, CONTENT_W_TW * TW, 9000 * TW)
        media.push({ buf, size })
        const relId = 'rId' + (100 + media.length)
        body.push(imagePara(relId, box.cx, box.cy, media.length))
        if (s.caption) body.push(para(run(s.caption, { sz: 18, color: '6B7280' }), { align: 'center', after: 160 }))
      }
    }
  })

  }

  body.push(para('', { before: 200 }))
  body.push(para(run('— 完 —', { sz: 18, color: '9CA3AF' }), { align: 'center', before: 200 }))

  const footerXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0"/></w:pPr>' +
    '<w:fldSimple w:instr=" PAGE "><w:r><w:rPr>' + FONT + '<w:sz w:val="18"/><w:szCs w:val="18"/><w:color w:val="9CA3AF"/></w:rPr><w:t>1</w:t></w:r></w:fldSimple>' +
    '</w:p></w:ftr>'

  const sectPr = '<w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="' + PAGE_W + '" w:h="' + PAGE_H + '"/>' +
    '<w:pgMar w:top="' + MARGIN + '" w:right="' + MARGIN + '" w:bottom="' + MARGIN + '" w:left="' + MARGIN + '" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>'

  const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<w:document ' + W_NS + '><w:body>' + body.join('') + sectPr + '</w:body></w:document>'

  const stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:docDefaults><w:rPrDefault><w:rPr>' + FONT + '<w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:rPrDefault>' +
    '<w:pPrDefault><w:pPr><w:spacing w:after="60" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    '</w:styles>'

  const rels = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'
  ]
  media.forEach((m, i) => {
    rels.push('<Relationship Id="rId' + (101 + i) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image' + (i + 1) + '.' + m.size.type + '"/>')
  })
  const documentRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rels.join('') + '</Relationships>'

  const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
    '</Relationships>'

  const coreXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    '<dc:title>' + esc(title) + '</dc:title><dc:creator>' + esc(author) + '</dc:creator>' +
    '<cp:lastModifiedBy>' + esc(author) + '</cp:lastModifiedBy>' +
    '<dcterms:created xsi:type="dcterms:W3CDTF">' + new Date().toISOString() + '</dcterms:created>' +
    '</cp:coreProperties>'

  const appXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
    'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    '<Application>Fx Browser</Application></Properties>'

  const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/>' +
    '<Default Extension="jpeg" ContentType="image/jpeg"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    '</Types>'

  const files = [
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'word/document.xml', data: documentXml },
    { name: 'word/styles.xml', data: stylesXml },
    { name: 'word/footer1.xml', data: footerXml },
    { name: 'word/_rels/document.xml.rels', data: documentRels },
    { name: 'docProps/core.xml', data: coreXml },
    { name: 'docProps/app.xml', data: appXml }
  ]
  media.forEach((m, i) => files.push({ name: 'word/media/image' + (i + 1) + '.' + m.size.type, data: m.buf, store: false }))

  return makeZip(files)
}

/* ---------------- pptx ---------------- */

const P_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'

const SLIDE_W = 12192000
const SLIDE_H = 6858000

function aRun (text, o = {}) {
  const sz = Math.round((o.sz || 18) * 100)
  const color = o.color || '374151'
  const rpr = '<a:rPr lang="zh-CN" altLang="en-US" sz="' + sz + '"' + (o.b ? ' b="1"' : '') + ' dirty="0">' +
    '<a:solidFill><a:srgbClr val="' + color + '"/></a:solidFill>' +
    '<a:latin typeface="Helvetica Neue"/><a:ea typeface="PingFang SC"/></a:rPr>'
  return '<a:r>' + rpr + '<a:t>' + esc(String(text == null ? '' : text)) + '</a:t></a:r>'
}

function aTextParagraphs (text, o = {}, align) {
  const lines = String(text == null ? '' : text).split('\n')
  return lines.map(l => '<a:p><a:pPr algn="' + (align || 'l') + '"/>' + aRun(l, o) + '</a:p>').join('')
}

function shapeText (id, name, box, inner, anchor) {
  return '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="' + name + '"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>' +
    '<p:spPr><a:xfrm><a:off x="' + box.x + '" y="' + box.y + '"/><a:ext cx="' + box.w + '" cy="' + box.h + '"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>' +
    '<p:txBody><a:bodyPr wrap="square" anchor="' + (anchor || 't') + '"><a:normAutofit/></a:bodyPr><a:lstStyle/>' + inner + '</p:txBody></p:sp>'
}

function picShape (id, relId, box) {
  return '<p:pic><p:nvPicPr><p:cNvPr id="' + id + '" name="Picture ' + id + '"/>' +
    '<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>' +
    '<p:blipFill><a:blip r:embed="' + relId + '"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>' +
    '<p:spPr><a:xfrm><a:off x="' + box.x + '" y="' + box.y + '"/><a:ext cx="' + box.w + '" cy="' + box.h + '"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
}

function rectShape (id, box, color) {
  return '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="Rect ' + id + '"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
    '<p:spPr><a:xfrm><a:off x="' + box.x + '" y="' + box.y + '"/><a:ext cx="' + box.w + '" cy="' + box.h + '"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
    '<a:solidFill><a:srgbClr val="' + color + '"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr>' +
    '<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>'
}

const EMPTY_TREE = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'

function themeXml () {
  const accent = ['4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47']
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<a:theme ' + P_NS + ' name="FXK"><a:themeElements>' +
    '<a:clrScheme name="FXK">' +
    '<a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>' +
    '<a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>' +
    accent.map((c, i) => '<a:accent' + (i + 1) + '><a:srgbClr val="' + c + '"/></a:accent' + (i + 1) + '>').join('') +
    '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>' +
    '</a:clrScheme>' +
    '<a:fontScheme name="FXK">' +
    '<a:majorFont><a:latin typeface="Helvetica Neue"/><a:ea typeface="PingFang SC"/><a:cs typeface=""/></a:majorFont>' +
    '<a:minorFont><a:latin typeface="Helvetica Neue"/><a:ea typeface="PingFang SC"/><a:cs typeface=""/></a:minorFont>' +
    '</a:fontScheme>' +
    '<a:fmtScheme name="FXK">' +
    '<a:fillStyleLst>' + '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3) + '</a:fillStyleLst>' +
    '<a:lnStyleLst>' + '<a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>'.repeat(3) + '</a:lnStyleLst>' +
    '<a:effectStyleLst>' + '<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3) + '</a:effectStyleLst>' +
    '<a:bgFillStyleLst>' + '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3) + '</a:bgFillStyleLst>' +
    '</a:fmtScheme></a:themeElements></a:theme>'
}

function slideXml (content, bg) {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<p:sld ' + P_NS + '><p:cSld>' +
    (bg ? '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="' + bg + '"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' : '') +
    '<p:spTree>' + EMPTY_TREE + content + '</p:spTree></p:cSld>' +
    '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>'
}

export function buildPptx (opt = {}) {
  const title = opt.title || '操作手册'
  const subtitle = opt.subtitle || ''
  const author = opt.author || 'Fx Browser'
  const date = opt.date || new Date().toISOString().slice(0, 10)
  const steps = Array.isArray(opt.steps) ? opt.steps : []

  const slides = [] // { xml, mediaIndex }
  const media = []

  // 封面
  const coverInner =
    '<a:p><a:pPr algn="l"/></a:p>' +
    aTextParagraphs(title, { sz: 40, b: true, color: '111827' }) +
    aTextParagraphs(subtitle, { sz: 20, color: '4B5563' }) +
    '<a:p><a:pPr algn="l"/></a:p>' +
    aTextParagraphs(date + '　·　' + author, { sz: 14, color: '9CA3AF' })
  slides.push({
    xml: slideXml(
      rectShape(20, { x: 914400, y: 1860000, w: 1460000, h: 60000 }, '4F46E5') +
      shapeText(2, 'Title', { x: 914400, y: 2000000, w: 10363200, h: 2600000 }, coverInner, 'ctr'),
      'F8FAFC'
    ),
    mediaIndex: -1
  })

  steps.forEach((s, i) => {
    const parts = []
    const total = steps.length + 1
    parts.push(rectShape(20, { x: 0, y: 0, w: SLIDE_W, h: 90000 }, '4F46E5'))
    parts.push(shapeText(9, 'Page', { x: SLIDE_W - 1800000, y: SLIDE_H - 480000, w: 1500000, h: 320000 },
      aTextParagraphs((i + 2) + ' / ' + total, { sz: 11, color: '9CA3AF' }, 'r'), 'ctr'))
    const head = (i + 1) + ' / ' + steps.length + '　' + (s.title || ('步骤 ' + (i + 1)))
    parts.push(shapeText(2, 'Header', { x: 457200, y: 280000, w: 11277600, h: 560000 },
      aTextParagraphs(head, { sz: 24, b: true, color: '111827' }), 'ctr'))

    let mi = -1
    if (s.image) {
      let buf = null
      if (Buffer.isBuffer(s.image)) buf = s.image
      else if (typeof s.image === 'string' && fs.existsSync(s.image)) buf = fs.readFileSync(s.image)
      if (buf) {
        const size = imageSize(buf)
        media.push({ buf, size })
        mi = media.length
        const maxW = 11277600
        const maxH = s.desc ? 4300000 : 5100000
        const b = fitBox(size.w * EMU_PX, size.h * EMU_PX, maxW, maxH, 2)
        const w = b.cx
        const h = b.cy
        const x = Math.round((SLIDE_W - w) / 2)
        const y = 940000
        parts.push(picShape(3, 'rId20', { x, y, w, h }))
      }
    }
    if (s.desc) {
      parts.push(shapeText(4, 'Desc', { x: 640000, y: 5480000, w: 10912000, h: 1000000 },
        aTextParagraphs(s.desc, { sz: 14, color: '374151' }), 'ctr'))
    }
    slides.push({ xml: slideXml(parts.join(''), null), mediaIndex: mi })
  })

  const n = slides.length
  const presRels = ['<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>']
  const sldIds = []
  slides.forEach((s, i) => {
    const rid = 'rId' + (10 + i)
    presRels.push('<Relationship Id="' + rid + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide' + (i + 1) + '.xml"/>')
    sldIds.push('<p:sldId id="' + (256 + i) + '" r:id="' + rid + '"/>')
  })

  const presentationXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<p:presentation ' + P_NS + ' saveSubsetFonts="1">' +
    '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
    '<p:sldIdLst>' + sldIds.join('') + '</p:sldIdLst>' +
    '<p:sldSz cx="' + SLIDE_W + '" cy="' + SLIDE_H + '"/><p:notesSz cx="6858000" cy="9144000"/>' +
    '</p:presentation>'

  const presentationRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + presRels.join('') + '</Relationships>'

  const masterXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<p:sldMaster ' + P_NS + '><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' +
    '<p:spTree>' + EMPTY_TREE + '</p:spTree></p:cSld>' +
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" ' +
    'accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>'

  const masterRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>' +
    '</Relationships>'

  const layoutXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<p:sldLayout ' + P_NS + ' type="blank" preserve="1"><p:cSld name="空白">' +
    '<p:spTree>' + EMPTY_TREE + '</p:spTree></p:cSld>' +
    '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>'

  const layoutRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>' +
    '</Relationships>'

  const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/>' +
    '<Default Extension="jpeg" ContentType="image/jpeg"/>' +
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>' +
    '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>' +
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
    slides.map((s, i) => '<Override PartName="/ppt/slides/slide' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>').join('') +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    '</Types>'

  const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
    '</Relationships>'

  const coreXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    '<dc:title>' + esc(title) + '</dc:title><dc:creator>' + esc(author) + '</dc:creator>' +
    '<dcterms:created xsi:type="dcterms:W3CDTF">' + new Date().toISOString() + '</dcterms:created></cp:coreProperties>'

  const appXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
    'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    '<Application>Fx Browser</Application><Slides>' + n + '</Slides></Properties>'

  const files = [
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'ppt/presentation.xml', data: presentationXml },
    { name: 'ppt/_rels/presentation.xml.rels', data: presentationRels },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: masterXml },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: masterRels },
    { name: 'ppt/slideLayouts/slideLayout1.xml', data: layoutXml },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: layoutRels },
    { name: 'ppt/theme/theme1.xml', data: themeXml() },
    { name: 'docProps/core.xml', data: coreXml },
    { name: 'docProps/app.xml', data: appXml }
  ]

  slides.forEach((s, i) => {
    files.push({ name: 'ppt/slides/slide' + (i + 1) + '.xml', data: s.xml })
    const rels = ['<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>']
    if (s.mediaIndex > 0) {
      const m = media[s.mediaIndex - 1]
      rels.push('<Relationship Id="rId20" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image' + s.mediaIndex + '.' + m.size.type + '"/>')
    }
    files.push({
      name: 'ppt/slides/_rels/slide' + (i + 1) + '.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rels.join('') + '</Relationships>'
    })
  })
  media.forEach((m, i) => files.push({ name: 'ppt/media/image' + (i + 1) + '.' + m.size.type, data: m.buf }))

  return makeZip(files)
}
