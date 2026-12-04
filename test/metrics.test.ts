import { api, closeAllSockets, resetState, setupParty, startTestInstance } from './helpers.ts'
import { createRedis } from '../src/redis.ts'
import type { Instance } from '../src/server.ts'

let A: Instance, B: Instance
beforeAll(async () => { A = await startTestInstance(); B = await startTestInstance() })
afterAll(async () => { await A.close(); await B.close() })
beforeEach(resetState)
afterEach(closeAllSockets)

test('metrics totals agree across instances', async () => {
  const p = await setupParty(A) // u1 creates and joins on A
  const host = await p.enter(A, 'u1')
  const guest = await p.enter(B, 'u2') // u2 joins on B
  const asHost = api(A, p.tokens.u1)
  await asHost.post(`/parties/${p.partyId}/start`)
  await asHost.post(`/parties/${p.partyId}/playback`, { action: 'pause' })
  await asHost.post(`/parties/${p.partyId}/playback`, { action: 'pause' }) // no-op: not counted
  await asHost.post(`/parties/${p.partyId}/playback`, { action: 'play' })
  for (const e of ['👍', '🔥', '😂']) guest.send({ type: 'reaction', emoji: e })
  for (let i = 0; i < 3; i++) await host.next('reaction')
  host.close()
  await guest.next('playback', (m) => m.reason === 'host_disconnected')
  await guest.next('presence', (m) => m.participants.some((x: any) => x.userId === 'u1' && !x.connected))
  const expected = {
    partiesCreated: 1, partiesStarted: 1, joins: 2, reactions: 3, playbackCommands: 2, hostDisconnects: 1, activeConnections: 1,
  }
  expect((await api(A).get('/metrics')).body).toEqual(expected)
  expect((await api(B).get('/metrics')).body).toEqual(expected)
})

test('a failing metrics counter never stops an event or a command', async () => {
  // A real Redis failure: HINCRBY on a string key fails with WRONGTYPE.
  const redis = createRedis(process.env.REDIS_URL!)
  await redis.set('metrics', 'not a hash')
  try {
    const p = await setupParty(A) // create + join still succeed
    const host = await p.enter(A, 'u1')
    const guest = await p.enter(B, 'u2')
    const asHost = api(A, p.tokens.u1)
    expect((await asHost.post(`/parties/${p.partyId}/start`)).status).toBe(200)
    await guest.next('started')
    expect((await asHost.post(`/parties/${p.partyId}/playback`, { action: 'pause' })).status).toBe(200)
    await guest.next('playback', (m) => m.reason === 'host' && m.playback.status === 'PAUSED')
    await asHost.post(`/parties/${p.partyId}/playback`, { action: 'play' })
    guest.send({ type: 'reaction', emoji: '🔥' })
    await host.next('reaction')
    host.close()
    await guest.next('playback', (m) => m.reason === 'host_disconnected')
    expect(guest.isOpen()).toBe(true)
  } finally {
    redis.disconnect()
  }
})
