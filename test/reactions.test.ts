import { closeAllSockets, resetState, setupParty, startTestInstance } from './helpers.ts'
import type { Instance } from '../src/server.ts'

let A: Instance, B: Instance
beforeAll(async () => { A = await startTestInstance(); B = await startTestInstance() })
afterAll(async () => { await A.close(); await B.close() })
beforeEach(resetState)
afterEach(closeAllSockets)

async function connected() {
  const p = await setupParty(A)
  return { p, host: await p.enter(A, 'u1'), guest: await p.enter(B, 'u2') }
}

test('reaction reaches all including sender across instances', async () => {
  const { host, guest } = await connected()
  guest.send({ type: 'reaction', emoji: '🔥' })
  for (const s of [host, guest]) {
    expect(await s.next('reaction')).toMatchObject({ emoji: '🔥', userId: 'u2', name: 'Ravi' })
  }
})

test('cross-instance reaction delivered within 500 ms', async () => {
  const { host, guest } = await connected()
  const t0 = Date.now()
  guest.send({ type: 'reaction', emoji: '👍' })
  await host.next('reaction')
  expect(Date.now() - t0).toBeLessThan(500)
})

test('bad emoji rejected, socket open', async () => {
  const { host, guest } = await connected()
  guest.send({ type: 'reaction', emoji: '💩' })
  expect((await guest.next('error')).code).toBe('bad_reaction')
  await host.none('reaction', 200)
  guest.send({ type: 'reaction', emoji: '👍' })
  expect((await host.next('reaction')).emoji).toBe('👍')
})

test('reactions over rate limit rejected, socket open', async () => {
  const { host, guest } = await connected()
  for (let i = 0; i < 8; i++) guest.send({ type: 'reaction', emoji: '😂' })
  for (let i = 0; i < 3; i++) expect((await guest.next('error')).code).toBe('rate_limited')
  for (let i = 0; i < 5; i++) await host.next('reaction')
  await host.none('reaction', 200)
  expect(guest.isOpen()).toBe(true)
})

test('malformed messages rejected, socket open', async () => {
  const { guest } = await connected()
  guest.send('not json')
  expect((await guest.next('error')).code).toBe('bad_message')
  guest.send({ type: 'chat', text: 'hi' })
  expect((await guest.next('error')).code).toBe('bad_message')
  expect(guest.isOpen()).toBe(true)
  guest.send('x'.repeat(5000))
  expect((await guest.closed).code).toBe(1009)
})

test('reaction sent right after open is not dropped', async () => {
  const p = await setupParty(A)
  const host = await p.enter(A, 'u1')
  await p.join(B, 'u2')
  const { connectWs } = await import('./helpers.ts')
  const guest = await connectWs(B, p.partyId, p.tokens.u2)
  guest.send({ type: 'reaction', emoji: '❤️' }) // before hello: the server is still registering the socket
  expect((await host.next('reaction')).emoji).toBe('❤️')
})
