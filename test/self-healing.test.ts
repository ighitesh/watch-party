// Regression tests from review checkpoint 2 (docs/reviews/02-after-task-9.md).
import { api, closeAllSockets, connectWs, resetState, setupParty, startTestInstance } from './helpers.ts'
import { createRedis, type Redis } from '../src/redis.ts'
import { createPool } from '../src/db/pool.ts'
import type { Instance } from '../src/server.ts'

const FAST = { leaseIntervalMs: 200, leaseTtlMs: 1500, sweepIntervalMs: 200 }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const hostDropped = (m: any) => m.reason === 'host_disconnected'
let redis: Redis
const running: Instance[] = []
async function start() {
  const inst = await startTestInstance(FAST)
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

async function liveParty(hostOn: Instance, guestOn: Instance) {
  const p = await setupParty(hostOn)
  const host = await p.enter(hostOn, 'u1')
  const guest = await p.enter(guestOn, 'u2')
  await api(hostOn, p.tokens.u1).post(`/parties/${p.partyId}/start`)
  return { p, host, guest }
}

test('an instance whose lease lapsed drops its sockets so they reconnect and reclaim', async () => {
  const A = await start()
  const B = await start()
  const { p, host } = await liveParty(A, B)
  await redis.del(`instance:${A.config.instanceId}:alive`) // as if A had stalled past its TTL
  expect((await Promise.race([host.closed, sleep(5000).then(() => ({ code: -1 }))])).code).toBe(1012)
  const back = await connectWs(A, p.partyId, p.tokens.u1)
  await back.next('hello')
  const res = await api(A, p.tokens.u1).post(`/parties/${p.partyId}/playback`, { action: 'play' })
  expect(res.status).toBe(200)
})

test('a playing party whose host has no presence gets paused', async () => {
  const A = await start()
  const B = await start()
  const { p, guest } = await liveParty(A, B)
  await redis.hdel(`party:${p.partyId}:presence`, 'u1') // presence lost (e.g. Redis data loss)
  const e = await guest.next('playback', hostDropped, 5000)
  expect(e.playback.status).toBe('PAUSED')
})

test('one failed pause during takeover does not abandon the other parties', async () => {
  const A = await start()
  const B = await start()
  const x = await liveParty(A, B)
  const y = await liveParty(A, B)
  const pool = createPool(process.env.DATABASE_URL!)
  // Pausing X fails until the trigger is dropped, as during a short Postgres outage.
  await pool.query(`CREATE OR REPLACE FUNCTION fail_x() RETURNS trigger AS $$ BEGIN
      IF NEW.party_id = '${x.p.partyId}' THEN RAISE EXCEPTION 'injected failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`)
  await pool.query('CREATE TRIGGER fail_x BEFORE UPDATE ON playback FOR EACH ROW EXECUTE FUNCTION fail_x()')
  try {
    await A.crash()
    await sleep(3000) // lease expiry + several sweeps while X keeps failing
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS fail_x ON playback; DROP FUNCTION IF EXISTS fail_x()')
    await pool.end()
  }
  expect((await y.guest.next('playback', hostDropped, 5000)).playback.status).toBe('PAUSED')
  expect((await x.guest.next('playback', hostDropped, 5000)).playback.status).toBe('PAUSED')
})
