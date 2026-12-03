import { api, closeAllSockets, connectWs, resetState, setupParty, startTestInstance } from './helpers.ts'
import type { Instance } from '../src/server.ts'

// Not tighter: the servers share this process with the test, and a short stall must not drop a guest.
const HB = { heartbeatIntervalMs: 250, heartbeatTimeoutMs: 1200 }
let A: Instance, B: Instance
beforeAll(async () => { A = await startTestInstance(HB); B = await startTestInstance(HB) })
afterAll(async () => { await A.close(); await B.close() })
beforeEach(resetState)
afterEach(closeAllSockets)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const hostDropped = (m: any) => m.reason === 'host_disconnected'

/** Live party: host on A (optionally not answering pings), u2 on B, u3 on A. */
async function live(opts: { hostAutoPong?: boolean } = {}) {
  const p = await setupParty(A)
  const host = await connectWs(A, p.partyId, p.tokens.u1, { autoPong: opts.hostAutoPong ?? true })
  await host.next('hello')
  const u2 = await p.enter(B, 'u2')
  const u3 = await p.enter(A, 'u3')
  const asHost = api(A, p.tokens.u1)
  await asHost.post(`/parties/${p.partyId}/start`)
  const startedAt = Date.now()
  return { p, host, u2, u3, asHost, startedAt }
}

test('host clean close pauses everyone', async () => {
  const { host, u2, u3, startedAt } = await live()
  await sleep(300)
  host.close()
  const closedAt = Date.now()
  for (const s of [u2, u3]) {
    const e = await s.next('playback', hostDropped)
    expect(e.playback).toMatchObject({ status: 'PAUSED', version: 2 })
    expect(Math.abs(e.playback.positionMs - (closedAt - startedAt))).toBeLessThanOrEqual(300)
  }
})

test('host heartbeat timeout pauses everyone', async () => {
  const { host, u2 } = await live({ hostAutoPong: false })
  const t0 = Date.now()
  const e = await u2.next('playback', hostDropped, 2000)
  expect(e.playback.status).toBe('PAUSED')
  expect(Date.now() - t0).toBeLessThan(1200 + 250 + 800)
  expect((await host.closed).code).toBe(1006) // terminated by the server
})

test('host resumes from paused position', async () => {
  const { p, host, u2, asHost } = await live()
  await sleep(300)
  host.close()
  const paused = (await u2.next('playback', hostDropped)).playback
  const back = await connectWs(A, p.partyId, p.tokens.u1)
  expect((await back.next('hello')).party.playback).toEqual(paused)
  await sleep(200)
  const res = await asHost.post(`/parties/${p.partyId}/playback`, { action: 'play' })
  expect(res.body.playback).toMatchObject({ status: 'PLAYING', positionMs: paused.positionMs, version: paused.version + 1 })
})

test('guest drop does not affect others', async () => {
  const { p, u2, u3, asHost } = await live()
  u3.close()
  await u2.next('presence', (m) => m.participants.some((x: any) => x.userId === 'u3' && !x.connected))
  await u2.none('playback', 300)
  expect((await asHost.get(`/parties/${p.partyId}`)).body.playback.version).toBe(1)
})

test('host drop in lobby changes nothing', async () => {
  const p = await setupParty(A)
  const host = await p.enter(A, 'u1')
  const u2 = await p.enter(B, 'u2')
  host.close()
  await u2.next('presence', (m) => m.participants.some((x: any) => x.userId === 'u1' && !x.connected))
  await u2.none('playback', 200)
  expect((await api(B, p.tokens.u2).get(`/parties/${p.partyId}`)).body.playback.version).toBe(0)
})
