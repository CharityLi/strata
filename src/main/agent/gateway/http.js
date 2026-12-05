// HTTP 基础：读请求体 / 写响应（网关与 MCP 共用）

export function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) return resolve({})
      try { resolve(JSON.parse(raw)) } catch { reject(new Error('invalid json body')) }
    })
    req.on('error', reject)
  })
}

export function send(res, code, obj) {
  const isBuf = Buffer.isBuffer(obj)
  const isStr = typeof obj === 'string'
  res.writeHead(code, {
    'content-type': isBuf ? 'image/png' : isStr ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type, x-fxk-token',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  })
  res.end(isBuf || isStr ? obj : JSON.stringify(obj))
}
