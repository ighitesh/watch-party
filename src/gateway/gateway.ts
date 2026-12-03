import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { verifyToken } from '../auth.ts'
import type { Bus } from '../bus.ts'
import type { Config } from '../config.ts'
import type { PartyService } from '../party/service.ts'
import { claim, release } from '../presence/presence.ts'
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
  const parties = new Map<string, Set<Conn>>() // this instance's sockets, by party
  const pending = new Set<Promise<void>>() // close handlers still running
  let crashed = false

  const send = (ws: WebSocket, event: ServerEvent) => ws.send(JSON.stringify(event))

  function onChannel(partyId: string) {
    return (msg: ChannelMessage) => {
      const conns = parties.get(partyId)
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
  const channelHandlers = new Map<string, (msg: ChannelMessage) => void>()

  async function register(c: Conn) {
    let set = parties.get(c.partyId)
    if (!set) {
      parties.set(c.partyId, (set = new Set()))
      const h = onChannel(c.partyId)
      channelHandlers.set(c.partyId, h)
      await bus.subscribe(c.partyId, h)
    }
    set.add(c)
  }

  async function onClose(c: Conn) {
    const set = parties.get(c.partyId)
    set?.delete(c)
    if (set && set.size === 0) {
      parties.delete(c.partyId)
      const h = channelHandlers.get(c.partyId)!
      channelHandlers.delete(c.partyId)
      await bus.unsubscribe(c.partyId, h)
    }
    if (crashed || c.replaced) return
    const r = await release(redis, { partyId: c.partyId, userId: c.userId, connId: c.connId })
    if (!r.released) return
    await service.publishPresence(c.partyId)
    if (r.role === 'HOST') await deps.onHostDisconnected(c.partyId)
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

    const connId = randomUUID()
    const r = await claim(redis, {
      partyId, userId, connId, role: member.role, instanceId: config.instanceId, max: member.maxParticipants,
    })
    if (r.status === 'full') return ws.close(4003, 'party full')
    if (r.status === 'replaced') await bus.publish(partyId, { kind: 'kick', connId: r.oldConnId! })

    const c: Conn = { ws, connId, partyId, userId, role: member.role, replaced: false }
    await register(c) // subscribe before reading the snapshot, so nothing falls in between (C10)
    conn = c
    if (closed) return track(onClose(c))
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
      for (const set of parties.values()) for (const c of set) c.ws.close(1001, 'server shutting down')
      while (parties.size > 0 || pending.size > 0) await Promise.all([...pending, new Promise((r) => setTimeout(r, 10))])
      wss.close()
    },
    /** Test hook simulating a crash: drop sockets without touching Redis. */
    crash() {
      crashed = true
      for (const set of parties.values()) for (const c of set) c.ws.terminate()
      wss.close()
    },
  }
}
