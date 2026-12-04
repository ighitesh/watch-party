import { api, closeAllSockets, connectWs, resetState, setupParty, startTestInstance } from './helpers.ts'
import { connectedUsers } from '../src/presence/presence.ts'
import { createRedis, type Redis } from '../src/redis.ts'
import type { Instance } from '../src/server.ts'

// Not tighter: a short stall in this shared process must not make a live instance look dead.
const FAST = { leaseIntervalMs: 200, leaseTtlMs: 1500, sweepIntervalMs: 200 }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let redis: Redis
const running: Instance[] = []
async function start(overrides = {}) {
  const inst = await startTestInstance({ ...FAST, ...overrides })
  running.push(inst)
  return inst
}
beforeAll(() => { redis = createRedis(process.env.REDIS_URL!) })
afterAll(() => redis.disconnect())
beforeEach(resetState)
afterEach(async () => {
  await closeAllSockets()
  await Promise.all(running.splice(0).map((i) => i.close().catch(() => {})))
})

test('host instance crash pauses party and guests stay connected', async () => {
  const A = await start()
  const B = await start()
  const p = await setupParty(A)
  await p.enter(A, 'u1')
  const u2 = await p.enter(B, 'u2')
  const u3 = await p.enter(B, 'u3')
  await api(A, p.tokens.u1).post(`/parties/${p.partyId}/start`)
  await A.crash()
  const e = await u2.next('playback', (m) => m.reason === 'host_disconnected', 4000)
  expect(e.playback.status).toBe('PAUSED')
  await u2.next('presence', (m) => m.participants.some((x: any) => x.userId === 'u1' && !x.connected), 4000)
  expect(await u3.next('playback', (m) => m.reason === 'host_disconnected', 4000)).toBeTruthy()
  expect(u2.isOpen() && u3.isOpen()).toBe(true)
})

test('crashed instance guest seats are freed', async () => {
  const A = await start()
  const B = await start()
  const p = await setupParty(B, { max: 3 })
  await p.enter(B, 'u1')
  await p.enter(A, 'u2')
  await p.enter(A, 'u3')
  await A.crash()
  await sleep(2500)
  await p.join(B, 'u4')
  const u4 = await connectWs(B, p.partyId, p.tokens.u4)
  expect((await u4.next('hello')).party.id).toBe(p.partyId)
})

test('restarted instance cleans up its leftovers', async () => {
  const A = await start({ instanceId: 'restart-me', leaseTtlMs: 60_000 }) // lease outlives the restart
  const p = await setupParty(A)
  await p.enter(A, 'u2')
  await A.crash()
  expect((await connectedUsers(redis, p.partyId)).has('u2')).toBe(true) // the crash left it behind
  await start({ instanceId: 'restart-me' })
  expect((await connectedUsers(redis, p.partyId)).has('u2')).toBe(false)
})

test('a live instance is never swept', async () => {
  const A = await start()
  const B = await start()
  const p = await setupParty(A)
  const host = await p.enter(A, 'u1')
  await p.enter(B, 'u2')
  await sleep(3500) // several lease TTLs: A keeps renewing, so B must not sweep it
  expect((await connectedUsers(redis, p.partyId)).has('u1')).toBe(true)
  expect(host.isOpen()).toBe(true)
})
