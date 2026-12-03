import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { verifyToken } from '../auth.ts'
import type { Bus } from '../bus.ts'
import type { Config } from '../config.ts'
import type { PartyService } from '../party/service.ts'
import { claim, currentConnId, release } from '../presence/presence.ts'
import type { Redis } from '../redis.ts'
import type { ChannelMessage, Role, ServerEvent } from '../types.ts'

export type GatewayDeps = {
  service: PartyService
  redis: Redis
  bus: Bus
  config: Config
  onHostDisconnected(partyId: string): Promise<void>
}

type Conn = { ws: WebSocket; connId: string; partyId: string; userId: string; role: Role; replaced: boolean }

export type Gateway = ReturnType<typeof createGateway>

export function createGateway(deps: GatewayDeps) {
  const { service, redis, bus, config } = deps
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 })
  // This instance's sockets by party, with the party's channel subscription (shared by every socket of the party).
  const parties = new Map<string, { conns: Set<Conn>; ready: Promise<void>; handler: (msg: ChannelMessage) => void }>()
  const pending = new Set<Promise<void>>() // close handlers still running
  let crashed = false

  const send = (ws: WebSocket, event: ServerEvent) => ws.send(JSON.stringify(event))

  function onChannel(partyId: string) {
    return (msg: ChannelMessage) => {
      const conns = parties.get(partyId)?.conns
      if (!conns) return
      if (msg.kind === 'event') {
        for (const c of conns) send(c.ws, msg.event)
      } else {
        const c = [...conns].find((x) => x.connId === msg.connId)
        if (c) {
          c.replaced = true
          c.ws.close(4001, 'replaced')
        }
      }
    }
  }

  /** Adds the socket synchronously, then resolves once the party's channel is subscribed. */
  function register(c: Conn): Promise<void> {
    let local = parties.get(c.partyId)
    if (!local) {
      const handler = onChannel(c.partyId)
      local = { conns: new Set(), handler, ready: bus.subscribe(c.partyId, handler) }
      parties.set(c.partyId, local)
    }
    local.conns.add(c)
    return local.ready
  }

  async function unregister(c: Conn): Promise<void> {
    const local = parties.get(c.partyId)
    if (!local || !local.conns.delete(c) || local.conns.size > 0) return
    parties.delete(c.partyId)
    await bus.unsubscribe(c.partyId, local.handler)
  }

  async function onClose(c: Conn) {
    if (crashed) return
    try {
      if (c.replaced) return
      const r = await release(redis, { partyId: c.partyId, userId: c.userId, connId: c.connId })
      if (!r.released) return
      // Host drop first: it must not depend on the presence broadcast or unsubscribe succeeding.
      if (r.role === 'HOST') await deps.onHostDisconnected(c.partyId)
      await service.publishPresence(c.partyId)
    } finally {
      await unregister(c)
    }
  }

  function track(p: Promise<void>) {
    pending.add(p)
    p.catch((err) => console.error('gateway close handler failed', err)).finally(() => pending.delete(p))
  }

  async function onConnection(ws: WebSocket, req: IncomingMessage) {
    // ws closes the socket itself on bad frames (1009 oversized, 1002 protocol); without a listener they crash the process.
    ws.on('error', () => {})
    let conn: Conn | undefined
    let closed = false
    ws.on('close', () => {
      closed = true
      if (conn) track(onClose(conn))
    })
    const url = new URL(req.url ?? '', 'http://x')
    const partyId = url.searchParams.get('partyId') ?? ''
    const userId = verifyToken(url.searchParams.get('token') ?? '', config.tokenSecret)
    const member = userId ? await service.membership(partyId, userId) : null
    if (!userId || !member) return ws.close(4004, 'not a participant')
    if (closed) return // an abandoned attempt must not claim the seat and kick the user's live socket

    const connId = randomUUID()
    const r = await claim(redis, {
      partyId, userId, connId, role: member.role, instanceId: config.instanceId, max: member.maxParticipants,
    })
    if (r.status === 'full') return ws.close(4003, 'party full')

    const c: Conn = { ws, connId, partyId, userId, role: member.role, replaced: false }
    conn = c // from here the close handler releases the claim, even if a step below throws
    if (closed) return track(onClose(c))
    if (r.status === 'replaced') await bus.publish(partyId, { kind: 'kick', connId: r.oldConnId! })
    await register(c) // subscribe before reading the snapshot, so nothing falls in between (C10)
    if (closed) return
    // A kick published before this instance was subscribed is lost; now that we listen, re-check who owns the seat (D4).
    if ((await currentConnId(redis, partyId, userId)) !== connId) {
      c.replaced = true
      return ws.close(4001, 'replaced')
    }
    send(ws, { type: 'hello', connId, instanceId: config.instanceId, party: await service.get(userId, partyId) })
    await service.publishPresence(partyId)
  }

  return {
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
      if (!req.url?.startsWith('/ws')) return socket.destroy()
      wss.handleUpgrade(req, socket, head, (ws) => {
        onConnection(ws, req).catch((err) => {
          console.error('gateway connect failed', err)
          ws.close(1011, 'internal error')
        })
      })
    },
    /** Graceful: close every socket and let each release its presence. */
    async close() {
      for (const { conns } of parties.values()) for (const c of conns) c.ws.close(1001, 'server shutting down')
      while (parties.size > 0 || pending.size > 0) await Promise.all([...pending, new Promise((r) => setTimeout(r, 10))])
      wss.close()
    },
    /** Test hook simulating a crash: drop sockets without touching Redis. */
    crash() {
      crashed = true
      for (const { conns } of parties.values()) for (const c of conns) c.ws.terminate()
      wss.close()
    },
  }
}
