import { connectWs, closeAllSockets, resetState, setupParty, startTestInstance } from './helpers.ts'
import { connectedUsers, isConnected } from '../src/presence/presence.ts'
import { createRedis, type Redis } from '../src/redis.ts'
import type { Instance } from '../src/server.ts'

let A: Instance, B: Instance, redis: Redis
beforeAll(async () => {
  A = await startTestInstance()
  B = await startTestInstance()
  redis = createRedis(process.env.REDIS_URL!)
})
afterAll(async () => { await A.close(); await B.close(); redis.disconnect() })
beforeEach(resetState)
afterEach(closeAllSockets)

test('hello carries the party state', async () => {
  const p = await setupParty(A)
  const host = await connectWs(A, p.partyId, p.tokens.u1)
  const hello = await host.next('hello')
  expect(hello.instanceId).toBe(A.config.instanceId)
  expect(hello.party).toMatchObject({ id: p.partyId, status: 'LOBBY', playback: { version: 0 } })
  expect(typeof hello.connId).toBe('string')
})

test('presence crosses instances', async () => {
  const p = await setupParty(A)
  const host = await p.enter(A, 'u1')
  await p.enter(B, 'u2')
  const presence = await host.next('presence', (m) => m.participants.some((x: any) => x.userId === 'u2' && x.connected))
  expect(presence.participants.find((x: any) => x.userId === 'u1').connected).toBe(true)
})

test('newer connection replaces older without host drop', async () => {
  const p = await setupParty(A)
  const first = await p.enter(A, 'u1')
  const guest = await p.enter(B, 'u2')
  await p.enter(B, 'u1')
  expect((await first.closed).code).toBe(4001)
  await guest.none('presence', 300, (m) => m.participants.some((x: any) => x.userId === 'u1' && !x.connected))
  expect(await isConnected(redis, p.partyId, 'u1')).toBe(true)
})

test('party full rejects extra guest', async () => {
  const p = await setupParty(A, { max: 3 })
  await p.enter(A, 'u1')
  await p.enter(B, 'u2')
  await p.enter(A, 'u3')
  const join = await p.join(B, 'u4')
  expect(join.status).toBe(200)
  expect(join.body.full).toBe(true)
  const extra = await connectWs(B, p.partyId, p.tokens.u4)
  expect((await extra.closed).code).toBe(4003)
  expect(await isConnected(redis, p.partyId, 'u4')).toBe(false)
})

test('host can always connect to full party', async () => {
  const p = await setupParty(A, { max: 3 })
  await p.enter(B, 'u2')
  await p.enter(B, 'u3')
  const host = await connectWs(A, p.partyId, p.tokens.u1)
  expect((await host.next('hello')).party.id).toBe(p.partyId)
})

test('websocket rejects bad token and non-participant', async () => {
  const p = await setupParty(A)
  const before = await connectedUsers(redis, p.partyId)
  const forged = await connectWs(A, p.partyId, 'u1.forged')
  expect((await forged.closed).code).toBe(4004)
  const stranger = await connectWs(A, p.partyId, p.tokens.u5)
  expect((await stranger.closed).code).toBe(4004)
  const noParty = await connectWs(A, 'nope', p.tokens.u1)
  expect((await noParty.closed).code).toBe(4004)
  expect(await connectedUsers(redis, p.partyId)).toEqual(before)
})

test('guest disconnect frees seat and updates presence', async () => {
  const p = await setupParty(A, { max: 3 })
  const host = await p.enter(A, 'u1')
  await p.enter(B, 'u2')
  const u3 = await p.enter(B, 'u3')
  u3.close()
  await host.next('presence', (m) => m.participants.some((x: any) => x.userId === 'u3' && !x.connected))
  const u4 = await p.enter(A, 'u4')
  expect(u4.isOpen()).toBe(true)
})

test('oversized frame closes only that socket and the instance survives', async () => {
  const p = await setupParty(A)
  const host = await p.enter(A, 'u1')
  const guest = await p.enter(A, 'u2')
  guest.send('x'.repeat(5000))
  expect((await guest.closed).code).toBe(1009)
  expect((await fetch(`${A.url}/health`)).status).toBe(200)
  expect(host.isOpen()).toBe(true)
})
