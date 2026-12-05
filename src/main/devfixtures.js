import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '../../tests/fixtures')

/** 仅用于开发自检：本地静态页，验证 cookie 隔离与 Agent 操控 */
export function startDevFixtures(port = 8899) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x')
      let file = path.join(ROOT, decodeURIComponent(url.pathname))
      if (url.pathname.endsWith('/')) file = path.join(file, 'index.html')
      fs.readFile(file, (err, buf) => {
        if (err) { res.writeHead(404); res.end('not found'); return }
        const ext = path.extname(file).toLowerCase()
        const type = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'text/html; charset=utf-8'
        res.writeHead(200, { 'content-type': type })
        res.end(buf)
      })
    })
    server.on('error', () => resolve(null))
    server.listen(port, '127.0.0.1', () => {
      console.log('[devfixtures] http://127.0.0.1:' + port)
      resolve(server)
    })
  })
}
