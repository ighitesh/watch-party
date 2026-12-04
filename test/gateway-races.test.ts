// Regression tests from review checkpoint 1 (docs/reviews/01-after-task-5.md).
// Each builds a bare gateway with a slowed or failing dependency so the race is deterministic.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { closeAllSockets, connectWs, resetState, setupParty, startTestInstance, testConfig } from './helpers.ts'
import { createPool } from '../src/db/pool.ts'
import { createRedis, type Redis } from '../src/redis.ts'
import { createBus, type Bus } from '../src/bus.ts'
import { createPartyService, type PartyService } from '../src/party/service.ts'
import { createGateway } from '../src/gateway/gateway.ts'
import { connectedUsers, isConnected } from '../src/presence/presence.ts'
import type { Instance } from '../src/server.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function startBareGateway(wrap: { bus?: (b: Bus) => Bus; service?: (s: PartyService) => PartyService } = {}) {
  const config = testConfig()
  const pool = createPool(config.databaseUrl)
  const redis = createRedis(config.redisUrl)
  const sub = createRedis(config.redisUrl)
  const bus = (wrap.bus ?? ((b) => b))(createBus(redis, sub))
  const service = (wrap.service ?? ((s) => s))(createPartyService({ pool, redis, bus, config }))
  const gateway = createGateway({ service, redis, bus, config, onHostDisconnected: async () => {} })
  const server = http.createServer()
  server.on('upgrade', gateway.handleUpgrade)
  await new Promise<void>((r) => server.listen(0, r))
  return {
    instanceId: config.instanceId,
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    async close() {
      await gateway.close()
      server.close()
      await pool.end()
      redis.disconnect()
      sub.disconnect()
    },
  }
}

const slowSubscribe = (ms: number) => (b: Bus): Bus => ({
  ...b,
  subscribe: async (partyId, h) => { await sleep(ms); return b.subscribe(partyId, h) },
})

let A: Instance, redis: Redis
const bare: { close(): Promise<void> }[] = []
beforeAll(async () => { A = await startTestInstance(); redis = createRedis(process.env.REDIS_URL!) })
afterAll(async () => { await A.close(); redis.disconnect() })
beforeEach(resetState)
afterEach(async () => {
  await closeAllSockets()
  await Promise.all(bare.splice(0).map((g) => g.close()))
})

test('a quick close on the same instance does not leave another socket deaf', async () => {
  const p = await setupParty(A)
  const G = await startBareGateway({ bus: slowSubscribe(150) })
  bare.push(G)
  const hostP = connectWs(G, p.partyId, p.tokens.u1) // first socket for the party: subscribe is slow
  await sleep(30)
  await p.join(A, 'u2')
  const quick = await connectWs(G, p.partyId, p.tokens.u2)
  quick.close() // closes while the host's subscribe is still pending
  const host = await hostP
  await host.next('hello')
  await sleep(200)
  await p.enter(A, 'u3')
  await host.next('presence', (m) => m.participants.some((x: any) => x.userId === 'u3' && x.connected))
})

test('near-simultaneous connects of one user leave exactly one live socket', async () => {
  const p = await setupParty(A)
  const G = await startBareGateway({ bus: slowSubscribe(150) })
  bare.push(G)
  const older = await connectWs(G, p.partyId, p.tokens.u1) // claims, then waits on subscribe
  // wait until the older socket really holds the seat (a fixed sleep raced on a slow machine)
  while ((await connectedUsers(redis, p.partyId)).get('u1')?.instanceId !== G.instanceId) await sleep(5)
  const newer = await connectWs(A, p.partyId, p.tokens.u1) // replaces it; the kick is sent before G listens
  await newer.next('hello')
  expect((await Promise.race([older.closed, sleep(800).then(() => ({ code: -1 }))])).code).toBe(4001)
  expect(newer.isOpen()).toBe(true)
  expect((await connectedUsers(redis, p.partyId)).get('u1')?.instanceId).toBe(A.config.instanceId)
})

test('a failure after claiming releases the seat', async () => {
  const p = await setupParty(A)
  const G = await startBareGateway({
    bus: (b) => ({ ...b, subscribe: async () => { throw new Error('redis down') } }),
  })
  bare.push(G)
  await p.join(A, 'u2')
  const s = await connectWs(G, p.partyId, p.tokens.u2)
  expect((await s.closed).code).toBe(1011)
  await sleep(100)
  expect(await isConnected(redis, p.partyId, 'u2')).toBe(false)
})

test('an abandoned connect attempt does not kick the working socket', async () => {
  const p = await setupParty(A)
  const G = await startBareGateway({
    service: (s) => ({ ...s, membership: async (...a) => { await sleep(150); return s.membership(...a) } }),
  })
  bare.push(G)
  const working = await p.enter(A, 'u1')
  const abandoned = await connectWs(G, p.partyId, p.tokens.u1)
  abandoned.close() // gone before the server finished checking membership
  await sleep(400)
  expect(working.isOpen()).toBe(true)
})
