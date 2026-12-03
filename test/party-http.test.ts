import { api, loginAs, resetState, startTestInstance } from './helpers.ts'
import type { Instance } from '../src/server.ts'

let inst: Instance
const t: Record<string, string> = {}
beforeAll(async () => {
  inst = await startTestInstance()
  for (const u of ['u1', 'u2', 'u3', 'u4']) t[u] = await loginAs(inst, u)
})
afterAll(async () => { await inst.close() })
beforeEach(resetState)

async function createParty(body: object = { contentId: 'bbb' }) {
  const res = await api(inst, t.u1).post('/parties', body)
  const invite = res.body?.inviteUrl ? new URL(res.body.inviteUrl).searchParams.get('invite') : undefined
  return { res, id: res.body?.id as string, invite }
}

test('create returns lobby party with invite link', async () => {
  const { res } = await createParty()
  expect(res.status).toBe(201)
  expect(res.body).toMatchObject({
    hostId: 'u1',
    status: 'LOBBY',
    maxParticipants: 10,
    content: { id: 'bbb', durationMs: 596480 },
    playback: { status: 'PAUSED', positionMs: 0, version: 0 },
    participants: [{ userId: 'u1', name: 'Asha', role: 'HOST', connected: false }],
  })
  expect(res.body.inviteUrl).toMatch(/\/p\/[a-z0-9]{8}\?invite=/)
  expect(typeof res.body.serverTime).toBe('number')
})

test('create rejects unknown content', async () => {
  const { res } = await createParty({ contentId: 'nope' })
  expect(res.status).toBe(400)
  expect(res.body.error.code).toBe('bad_content')
})

test('create rejects limit out of range', async () => {
  for (const maxParticipants of [1, 51, 2.5]) {
    expect((await createParty({ contentId: 'bbb', maxParticipants })).res.status).toBe(400)
  }
  expect((await createParty({ contentId: 'bbb', maxParticipants: 3 })).res.body.maxParticipants).toBe(3)
})

test('create requires auth', async () => {
  const res = await api(inst).post('/parties', { contentId: 'bbb' })
  expect(res.status).toBe(401)
  expect(res.body.error.code).toBe('unauthorized')
})

test('join with valid invite', async () => {
  const { id, invite } = await createParty()
  const res = await api(inst, t.u2).post(`/parties/${id}/join`, { inviteToken: invite })
  expect(res.status).toBe(200)
  expect(res.body.participants).toContainEqual({ userId: 'u2', name: 'Ravi', role: 'GUEST', connected: false })
  expect(res.body.inviteUrl).toBeUndefined()
  expect(res.body.full).toBe(false)
})

test('host joins own party without invite', async () => {
  const { id } = await createParty()
  const res = await api(inst, t.u1).post(`/parties/${id}/join`, {})
  expect(res.status).toBe(200)
  expect(res.body.inviteUrl).toBeDefined()
})

test('host join with no body at all', async () => {
  const { id } = await createParty()
  const res = await fetch(`${inst.url}/parties/${id}/join`, { method: 'POST', headers: { authorization: `Bearer ${t.u1}` } })
  expect(res.status).toBe(200)
})

test('join is idempotent', async () => {
  const { id, invite } = await createParty()
  await api(inst, t.u2).post(`/parties/${id}/join`, { inviteToken: invite })
  const res = await api(inst, t.u2).post(`/parties/${id}/join`, { inviteToken: invite })
  expect(res.status).toBe(200)
  expect(res.body.participants.filter((p: any) => p.userId === 'u2')).toHaveLength(1)
})

test('join rejects bad invite', async () => {
  const { id } = await createParty()
  for (const body of [{ inviteToken: 'wrong' }, {}]) {
    const res = await api(inst, t.u2).post(`/parties/${id}/join`, body)
    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('bad_invite')
  }
})

test('forwarded link works for another user', async () => {
  const { id, invite } = await createParty()
  await api(inst, t.u2).post(`/parties/${id}/join`, { inviteToken: invite })
  expect((await api(inst, t.u3).post(`/parties/${id}/join`, { inviteToken: invite })).status).toBe(200)
})

test('get party rejects non-participant', async () => {
  const { id } = await createParty()
  const res = await api(inst, t.u4).get(`/parties/${id}`)
  expect(res.status).toBe(403)
  expect(res.body.error.code).toBe('not_participant')
  expect((await api(inst, t.u4).get('/parties/zzzzzzzz')).status).toBe(404)
  expect((await api(inst, t.u4).post('/parties/zzzzzzzz/join', { inviteToken: 'x' })).status).toBe(404)
})

test('APIs require token', async () => {
  const { id } = await createParty()
  expect((await api(inst).post(`/parties/${id}/join`, {})).status).toBe(401)
  expect((await api(inst).get(`/parties/${id}`)).status).toBe(401)
  expect((await api(inst, 'u1.forged').get(`/parties/${id}`)).status).toBe(401)
})

test('user id in body is ignored', async () => {
  const res = await api(inst, t.u2).post('/parties', { contentId: 'bbb', userId: 'u1', hostId: 'u1' })
  expect(res.status).toBe(201)
  expect(res.body.hostId).toBe('u2')
})
