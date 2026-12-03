import { randomUUID } from 'node:crypto'
import { loadConfig, type Config } from '../src/config.ts'
import { startInstance } from '../src/server.ts'
import { createPool } from '../src/db/pool.ts'
import { createRedis } from '../src/redis.ts'

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    ...loadConfig({
      PORT: '0',
      INSTANCE_ID: `test-${randomUUID().slice(0, 8)}`,
      DATABASE_URL: process.env.DATABASE_URL,
      REDIS_URL: process.env.REDIS_URL,
      TOKEN_SECRET: 'test-secret',
    }),
    ...overrides,
  }
}

export function startTestInstance(overrides: Partial<Config> = {}) {
  return startInstance(testConfig(overrides))
}

export async function resetState() {
  const pool = createPool(process.env.DATABASE_URL!)
  try {
    // Running instances sweep in the background; a TRUNCATE landing mid-sweep can deadlock (40P01), so retry.
    for (let attempt = 1; ; attempt++) {
      try {
        await pool.query('TRUNCATE parties, participants, playback CASCADE')
        break
      } catch (err) {
        if ((err as { code?: string }).code !== '40P01' || attempt === 5) throw err
      }
    }
  } finally {
    await pool.end()
  }
  // Keep running instances' leases (instance:*:alive, instances): wiping them reads as a lapse and drops every socket.
  const redis = createRedis(process.env.REDIS_URL!)
  for (const pattern of ['party:*', 'instance:*:conns', 'metrics']) {
    const keys = await redis.keys(pattern)
    if (keys.length) await redis.del(...keys)
  }
  redis.disconnect()
}

export type ApiResult = { status: number; body: any }

export function api(inst: { url: string }, token?: string) {
  const call = async (method: string, path: string, body?: unknown): Promise<ApiResult> => {
    const headers: Record<string, string> = {}
    if (token) headers.authorization = `Bearer ${token}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    const res = await fetch(`${inst.url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : null }
  }
  return {
    get: (path: string) => call('GET', path),
    post: (path: string, body?: unknown) => call('POST', path, body ?? {}),
  }
}

export async function loginAs(inst: { url: string }, userId: string): Promise<string> {
  const res = await api(inst).post('/dev/login', { userId })
  if (res.status !== 200) throw new Error(`login ${userId} failed: ${res.status}`)
  return res.body.token
}

// ---- WebSocket test client ----
import WebSocket from 'ws'

export type TestSocket = {
  /** Resolves the first unconsumed message of `type` matching `pred`, waiting up to timeoutMs. */
  next(type: string, pred?: (m: any) => boolean, timeoutMs?: number): Promise<any>
  /** Throws if a message of `type` matching `pred` arrives within `ms`. */
  none(type: string, ms: number, pred?: (m: any) => boolean): Promise<void>
  send(obj: unknown): void
  closed: Promise<{ code: number }>
  isOpen(): boolean
  close(): void
  raw: WebSocket
}

const openSockets = new Set<WebSocket>()

export async function closeAllSockets() {
  const all = [...openSockets]
  openSockets.clear()
  await Promise.all(all.map((ws) => new Promise<void>((res) => {
    if (ws.readyState === WebSocket.CLOSED) return res()
    ws.once('close', () => res())
    ws.terminate()
  })))
}

export function connectWs(inst: { url: string }, partyId: string, token: string, opts: { autoPong?: boolean } = {}): Promise<TestSocket> {
  const ws = new WebSocket(`${inst.url.replace('http', 'ws')}/ws?partyId=${partyId}&token=${encodeURIComponent(token)}`,
    { autoPong: opts.autoPong ?? true })
  openSockets.add(ws)
  const buffer: any[] = []
  const waiters: { type: string; pred: (m: any) => boolean; resolve: (m: any) => void }[] = []
  ws.on('message', (data) => {
    const msg = JSON.parse(String(data))
    const i = waiters.findIndex((w) => w.type === msg.type && w.pred(msg))
    if (i >= 0) waiters.splice(i, 1)[0].resolve(msg)
    else buffer.push(msg)
  })
  const closed = new Promise<{ code: number }>((res) => ws.on('close', (code) => { openSockets.delete(ws); res({ code }) }))
  const sock: TestSocket = {
    next(type, pred = () => true, timeoutMs = 2000) {
      const i = buffer.findIndex((m) => m.type === type && pred(m))
      if (i >= 0) return Promise.resolve(buffer.splice(i, 1)[0])
      return new Promise((resolve, reject) => {
        const w = { type, pred, resolve: (m: any) => { clearTimeout(timer); resolve(m) } }
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(w), 1)
          reject(new Error(`timeout waiting for ${type}`))
        }, timeoutMs)
        waiters.push(w)
      })
    },
    async none(type, ms, pred = () => true) {
      await new Promise((r) => setTimeout(r, ms))
      const hit = buffer.find((m) => m.type === type && pred(m))
      if (hit) throw new Error(`unexpected ${type}: ${JSON.stringify(hit)}`)
    },
    send: (obj) => ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)),
    closed,
    isOpen: () => ws.readyState === WebSocket.OPEN,
    close: () => ws.close(),
    raw: ws,
  }
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve(sock))
    ws.once('error', reject)
  })
}

/** u1 creates a party on `inst` and joins it; tokens for u1..u6 are valid on every instance. */
export async function setupParty(inst: { url: string }, opts: { max?: number; contentId?: string } = {}) {
  const tokens: Record<string, string> = {}
  for (const u of ['u1', 'u2', 'u3', 'u4', 'u5', 'u6']) tokens[u] = await loginAs(inst, u)
  const res = await api(inst, tokens.u1).post('/parties', { contentId: opts.contentId ?? 'bbb', maxParticipants: opts.max ?? 10 })
  const partyId: string = res.body.id
  const invite = new URL(res.body.inviteUrl).searchParams.get('invite')!
  await api(inst, tokens.u1).post(`/parties/${partyId}/join`, {})
  return {
    partyId,
    invite,
    tokens,
    join: (at: { url: string }, user: string) => api(at, tokens[user]).post(`/parties/${partyId}/join`, { inviteToken: invite }),
    /** join (if guest) then connect over WebSocket and wait for hello */
    async enter(at: { url: string }, user: string) {
      if (user !== 'u1') await this.join(at, user)
      const s = await connectWs(at, partyId, tokens[user])
      await s.next('hello')
      return s
    },
  }
}
