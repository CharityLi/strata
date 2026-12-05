import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Agent 身份：同一时刻可能有多个 Agent（多个会话 / 多个 MCP 客户端）在操作这个浏览器，
 * 界面上的「接管中」动效必须按 Agent 分开记，否则后动的一个会把前一个的动效顶掉。
 *
 * 身份来源（优先级从高到低）：
 *   ① 请求头 x-fxk-agent（客户端可以自己起名，最准）
 *   ② 同一个 TCP 连接（不同 Agent 是不同进程 → 必然不同连接），用 remotePort 兜底
 *   ③ 都没有就当作同一个 'agent'
 */
const store = new AsyncLocalStorage()

export function currentActor() {
  const s = store.getStore()
  return (s && s.actor) || 'agent'
}

export function runAs(actor, fn) {
  return store.run({ actor: String(actor || 'agent') }, fn)
}

export function actorOf(req) {
  const h = (req && req.headers) || {}
  const explicit = String(h['x-fxk-agent'] || h['x-agent-name'] || '').trim()
  if (explicit) return explicit.slice(0, 40)
  const sock = req && req.socket
  if (sock) {
    if (!sock.__fxkActor) sock.__fxkActor = 'conn-' + (sock.remotePort || 0)
    return sock.__fxkActor
  }
  return 'agent'
}
