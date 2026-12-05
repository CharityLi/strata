#!/usr/bin/env node
/**
 * strata-mcp-bridge —— 标准 MCP stdio ↔ Strata HTTP /mcp 轻量转发桥
 *
 * 设计要点：
 *   - 零外部依赖，只用 Node 内置模块与 fetch；
 *   - 每处理一行 JSON-RPC 都重新读取 gateway.json，
 *     Strata 重启换端口 / 换 token 时自动无缝重连；
 *   - token 永远不写死在任何配置里；
 *   - 202（例如 notifications/initialized）不向 stdout 输出；
 *   - 网关不可达时，对带 id 的请求返回标准 JSON-RPC -32001，进程不崩溃。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

const CANDIDATES = [
  'Library/Application Support/Strata/gateway.json',
  'Library/Application Support/Fx Browser/gateway.json',
  'Library/Application Support/FXK MultiContainer/gateway.json',
].map((p) => path.join(os.homedir(), p))

const UNREACHABLE_MESSAGE = 'Strata 未启动或本地网关不可达，请先打开 Strata.app'

function gatewayInfoPath() {
  const env = process.env.STRATA_GATEWAY_INFO || process.env.FXK_GATEWAY_INFO
  if (env) return env
  return CANDIDATES.find((p) => {
    try { return fs.existsSync(p) } catch { return false }
  }) || CANDIDATES[0]
}

/** 每次请求都重新读，保证 Strata 重启后端口/token 变化能被自动发现。 */
function readGatewayInfo() {
  const file = gatewayInfoPath()
  const raw = fs.readFileSync(file, 'utf8')
  const info = JSON.parse(raw)
  if (!info || !info.port || !info.token) {
    throw new Error(`gateway.json 缺少 port/token：${file}`)
  }
  return info
}

function hasId(message) {
  return message && Object.prototype.hasOwnProperty.call(message, 'id')
}

function writeLine(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n')
}

function writeError(message, code, text) {
  writeLine({
    jsonrpc: '2.0',
    id: hasId(message) ? message.id : null,
    error: { code, message: text },
  })
}

async function handleLine(line) {
  const trimmed = line.trim()
  if (!trimmed) return

  let message
  try {
    message = JSON.parse(trimmed)
  } catch {
    writeLine({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error：不是合法的 JSON-RPC 消息' },
    })
    return
  }

  let info
  try {
    info = readGatewayInfo()
  } catch (e) {
    process.stderr.write(`[strata-mcp-bridge] ${e?.message || e}\n`)
    if (hasId(message)) writeError(message, -32001, UNREACHABLE_MESSAGE)
    return
  }

  const headers = {
    'content-type': 'application/json',
    authorization: `Bearer ${info.token}`,
    'x-fxk-agent': process.env.STRATA_AGENT || 'strata-mcp',
  }

  let res
  try {
    res = await fetch(`http://127.0.0.1:${info.port}/mcp`, {
      method: 'POST',
      headers,
      body: trimmed,
    })
  } catch (e) {
    process.stderr.write(`[strata-mcp-bridge] ${e?.message || e}\n`)
    if (hasId(message)) writeError(message, -32001, UNREACHABLE_MESSAGE)
    return
  }

  // 通知类消息（如 notifications/initialized）网关返回 202，不产生响应。
  if (res.status === 202) return

  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    process.stderr.write(`[strata-mcp-bridge] HTTP ${res.status} ${detail}\n`)
    if (hasId(message)) {
      writeError(message, -32603, `Strata 网关返回 HTTP ${res.status}${detail ? '：' + detail.slice(0, 500) : ''}`)
    }
    return
  }

  const body = (await res.text()).trim()
  if (!body) return

  // 200：原样写回一行 JSON。若网关意外返回多行，压缩成单行以免破坏 stdio 帧。
  let oneLine = body
  try { oneLine = JSON.stringify(JSON.parse(body)) } catch {}
  process.stdout.write(oneLine.replace(/\r?\n/g, '') + '\n')
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
try {
  for await (const line of rl) {
    try {
      await handleLine(line)
    } catch (e) {
      // 单条消息失败不影响整个桥进程继续服务后续请求。
      process.stderr.write(`[strata-mcp-bridge] ${e?.message || e}\n`)
    }
  }
} catch (e) {
  process.stderr.write(`[strata-mcp-bridge] ${e?.message || e}\n`)
}
