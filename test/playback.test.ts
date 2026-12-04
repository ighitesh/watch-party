import { api, closeAllSockets, connectWs, resetState, setupParty, startTestInstance, type TestSocket } from './helpers.ts'
import { expectedPositionMs } from '../public/sync.js'
import type { Instance } from '../src/server.ts'

let A: Instance, B: Instance
beforeAll(async () => { A = await startTestInstance(); B = await startTestInstance() })
afterAll(async () => { await A.close(); await B.close() })
beforeEach(resetState)
afterEach(closeAllSockets)

/** Live-ready party: host u1 connected on A, guest u2 connected on B. */
async function connected() {
  const p = await setupParty(A)
  const host = await p.enter(A, 'u1')
  const guest = await p.enter(B, 'u2')
  const asHost = api(A, p.tokens.u1)
  return { p, host, guest, asHost, pb: (body: object) => asHost.post(`/parties/${p.partyId}/playback`, body) }
}
const playbackEvent = (s: TestSocket, version: number) => s.next('playback', (m) => m.playback.version === version)

test('start moves lobby to live and broadcasts', async () => {
  const { p, guest, asHost } = await connected()
  const res = await asHost.post(`/parties/${p.partyId}/start`)
  expect(res.status).toBe(200)
  expect(res.body).toMatchObject({ status: 'LIVE', playback: { status: 'PLAYING', positionMs: 0, version: 1 } })
  const started = await guest.next('started')
  expect(started.party).toMatchObject({ status: 'LIVE', playback: { version: 1 } })
  expect(started.party.inviteUrl).toBeUndefined()
})

test('start rejected for guest', async () => {
  const { p } = await connected()
  const res = await api(B, p.tokens.u2).post(`/parties/${p.partyId}/start`)
  expect(res.status).toBe(403)
  expect(res.body.error.code).toBe('not_host')
})

test('start rejected when already live', async () => {
  const { p, asHost } = await connected()
  await asHost.post(`/parties/${p.partyId}/start`)
  const res = await asHost.post(`/parties/${p.partyId}/start`)
  expect(res.status).toBe(409)
  expect(res.body.error.code).toBe('already_live')
})

test('playback rejected while in lobby', async () => {
  const { pb } = await connected()
  const res = await pb({ action: 'play' })
  expect(res.status).toBe(409)
  expect(res.body.error.code).toBe('party_not_live')
})

test('playback refused while host not connected', async () => {
  const { p, host, guest, asHost, pb } = await connected()
  host.close()
  await guest.next('presence', (m) => m.participants.some((x: any) => x.userId === 'u1' && !x.connected))
  const start = await asHost.post(`/parties/${p.partyId}/start`)
  expect(start.status).toBe(409)
  expect(start.body.error.code).toBe('host_not_connected')
  const again = await p.enter(A, 'u1')
  await asHost.post(`/parties/${p.partyId}/start`)
  again.close()
  await guest.next('presence', (m) => m.participants.some((x: any) => x.userId === 'u1' && !x.connected))
  const res = await pb({ action: 'pause' })
  expect(res.status).toBe(409)
  expect(res.body.error.code).toBe('host_not_connected')
})

test('host play/pause/seek reaches guests on other instance', async () => {
  const { p, guest, asHost, pb } = await connected()
  await asHost.post(`/parties/${p.partyId}/start`)
  expect((await pb({ action: 'pause' })).status).toBe(200)
  expect(await playbackEvent(guest, 2)).toMatchObject({ reason: 'host', playback: { status: 'PAUSED' } })
  await pb({ action: 'seek', positionMs: 30000 })
  expect((await playbackEvent(guest, 3)).playback).toMatchObject({ status: 'PAUSED', positionMs: 30000 })
  await pb({ action: 'play' })
  expect((await playbackEvent(guest, 4)).playback).toMatchObject({ status: 'PLAYING', positionMs: 30000 })
})

test('cross-instance playback delivered within 500 ms', async () => {
  const { p, guest, asHost, pb } = await connected()
  await asHost.post(`/parties/${p.partyId}/start`)
  const t0 = Date.now()
  await pb({ action: 'pause' })
  await playbackEvent(guest, 2)
  expect(Date.now() - t0).toBeLessThan(500)
})

test('pause position is computed by the server', async () => {
  const { p, asHost, pb } = await connected()
  await asHost.post(`/parties/${p.partyId}/start`)
  await new Promise((r) => setTimeout(r, 400))
  const res = await pb({ action: 'pause', positionMs: 999999 }) // a position on play/pause is ignored (C2)
  expect(res.body.playback.positionMs).toBeGreaterThanOrEqual(350)
  expect(res.body.playback.positionMs).toBeLessThan(1000)
})

test('guest cannot control playback', async () => {
  const { p, asHost } = await connected()
  await asHost.post(`/parties/${p.partyId}/start`)
  const res = await api(B, p.tokens.u2).post(`/parties/${p.partyId}/playback`, { action: 'pause' })
  expect(res.status).toBe(403)
  expect(res.body.error.code).toBe('not_host')
})

test('seek out of range rejected', async () => {
  const { p, asHost, pb } = await connected()
  await asHost.post(`/parties/${p.partyId}/start`)
  const res = await pb({ action: 'seek', positionMs: 596481 })
  expect(res.status).toBe(400)
  expect((await asHost.get(`/parties/${p.partyId}`)).body.playback.version).toBe(1)
})

test('bad playback bodies rejected', async () => {
  const { p, asHost, pb } = await connected()
  await asHost.post(`/parties/${p.partyId}/start`)
  for (const body of [{ action: 'seek' }, { action: 'seek', positionMs: -1 }, { action: 'seek', positionMs: 1.5 },
    { action: 'seek', positionMs: '10' }, { action: 'rewind' }, {}]) {
    const res = await pb(body)
    expect(res.status, JSON.stringify(body)).toBe(400)
  }
  expect((await asHost.get(`/parties/${p.partyId}`)).body.playback.version).toBe(1)
})

test('repeated play is a no-op', async () => {
  const { p, guest, asHost, pb } = await connected()
  await asHost.post(`/parties/${p.partyId}/start`)
  const res = await pb({ action: 'play' })
  expect(res.status).toBe(200)
  expect(res.body.playback.version).toBe(1)
  await guest.none('playback', 300)
})

test('concurrent host commands keep versions strict', async () => {
  const { p, guest, asHost, pb } = await connected()
  await asHost.post(`/parties/${p.partyId}/start`)
  const results = await Promise.all([1, 2, 3, 4, 5].map((i) => pb({ action: 'seek', positionMs: i * 1000 })))
  expect(results.map((r) => r.body.playback.version).sort()).toEqual([2, 3, 4, 5, 6])
  for (const v of [2, 3, 4, 5, 6]) await playbackEvent(guest, v)
  expect((await asHost.get(`/parties/${p.partyId}`)).body.playback.version).toBe(6)
})

test('late joiner gets current position', async () => {
  const { p, asHost } = await connected()
  await asHost.post(`/parties/${p.partyId}/start`)
  await new Promise((r) => setTimeout(r, 1200))
  const res = await p.join(B, 'u3')
  const pos = expectedPositionMs(res.body.playback, res.body.serverTime, 0, res.body.content.durationMs)
  expect(Math.abs(pos - 1200)).toBeLessThanOrEqual(500)
})

test('reconnect gets changes made while away', async () => {
  const { p, guest, asHost, pb } = await connected()
  await asHost.post(`/parties/${p.partyId}/start`)
  guest.close()
  await guest.closed
  await pb({ action: 'seek', positionMs: 60000 })
  const back = await connectWs(B, p.partyId, p.tokens.u2)
  expect((await back.next('hello')).party.playback).toMatchObject({ version: 2, positionMs: 60000, status: 'PLAYING' })
})
