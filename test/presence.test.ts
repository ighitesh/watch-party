import { claim, release, connectedUsers, isConnected, releaseInstance } from '../src/presence/presence.ts'
import { createRedis, type Redis } from '../src/redis.ts'
import { resetState } from './helpers.ts'

let redis: Redis
beforeAll(() => { redis = createRedis(process.env.REDIS_URL!) })
afterAll(() => redis.disconnect())
beforeEach(resetState)

const P = 'p1'
const guest = (userId: string, connId = `${userId}-c`, instanceId = 'i1', max = 3) =>
  claim(redis, { partyId: P, userId, connId, role: 'GUEST', instanceId, max })
const host = (connId = 'h-c', instanceId = 'i1', max = 3) =>
  claim(redis, { partyId: P, userId: 'u1', connId, role: 'HOST', instanceId, max })

test('claim ok then replaced returns old conn', async () => {
  expect(await guest('u2', 'c1')).toEqual({ status: 'ok' })
  expect(await guest('u2', 'c2')).toEqual({ status: 'replaced', oldConnId: 'c1' })
  expect((await connectedUsers(redis, P)).get('u2')).toEqual({ connId: 'c2', instanceId: 'i1', role: 'GUEST' })
})

test('release by replaced conn is a no-op', async () => {
  await guest('u2', 'c1')
  await guest('u2', 'c2')
  expect(await release(redis, { partyId: P, userId: 'u2', connId: 'c1' })).toEqual({ released: false })
  expect(await isConnected(redis, P, 'u2')).toBe(true)
  expect(await release(redis, { partyId: P, userId: 'u2', connId: 'c2' })).toEqual({ released: true, role: 'GUEST' })
  expect(await isConnected(redis, P, 'u2')).toBe(false)
})

test('guest refused when guest seats full', async () => {
  await host()
  expect((await guest('u2')).status).toBe('ok')
  expect((await guest('u3')).status).toBe('ok')
  expect((await guest('u4')).status).toBe('full')
  expect(await isConnected(redis, P, 'u4')).toBe(false)
  // an already-connected guest reconnecting is a replace, not a new seat
  expect((await guest('u3', 'u3-c2')).status).toBe('replaced')
})

test('host seat kept free when host absent', async () => {
  expect((await guest('u2')).status).toBe('ok')
  expect((await guest('u3')).status).toBe('ok')
  expect((await guest('u4')).status).toBe('full')
  expect((await host()).status).toBe('ok')
})

test('concurrent claims never exceed limit', async () => {
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => guest(`g${i}`)))
  expect(results.filter((r) => r.status === 'ok')).toHaveLength(2)
  expect((await connectedUsers(redis, P)).size).toBe(2)
})

test('releaseInstance releases only that instance', async () => {
  await host('h-c', 'i1')
  await guest('u2', 'c2', 'i2')
  await guest('u3', 'c3', 'i1')
  const released = await releaseInstance(redis, 'i1')
  expect(released.sort((a, b) => a.userId.localeCompare(b.userId))).toEqual([
    { partyId: P, userId: 'u1', role: 'HOST' },
    { partyId: P, userId: 'u3', role: 'GUEST' },
  ])
  expect([...(await connectedUsers(redis, P)).keys()]).toEqual(['u2'])
  expect(await releaseInstance(redis, 'i1')).toEqual([])
})

test('replace moves index to new instance', async () => {
  await guest('u2', 'c1', 'i1')
  await guest('u2', 'c2', 'i2')
  expect(await releaseInstance(redis, 'i1')).toEqual([])
  expect(await isConnected(redis, P, 'u2')).toBe(true)
  expect(await releaseInstance(redis, 'i2')).toEqual([{ partyId: P, userId: 'u2', role: 'GUEST' }])
})
