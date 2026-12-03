import { signToken, verifyToken } from '../src/auth.ts'
import { api, startTestInstance } from './helpers.ts'
import type { Instance } from '../src/server.ts'

let inst: Instance
beforeAll(async () => { inst = await startTestInstance() })
afterAll(async () => { await inst.close() })

test('dev login returns a token that verifies to the user', async () => {
  const res = await api(inst).post('/dev/login', { userId: 'u3' })
  expect(res.status).toBe(200)
  expect(res.body.user).toEqual({ id: 'u3', name: 'Meera', subscribed: true })
  expect(verifyToken(res.body.token, 'test-secret')).toBe('u3')
})

test('dev login rejects unknown user', async () => {
  const res = await api(inst).post('/dev/login', { userId: 'nobody' })
  expect(res.status).toBe(404)
  expect(res.body.error.code).toBe('unknown_user')
})

test('forged or malformed tokens are rejected', () => {
  expect(verifyToken('u1.bad', 'test-secret')).toBeNull()
  expect(verifyToken('nodot', 'test-secret')).toBeNull()
  expect(verifyToken('', 'test-secret')).toBeNull()
  expect(verifyToken(signToken('u1', 'other-secret'), 'test-secret')).toBeNull()
  // a valid signature for u1 must not verify once the user part is swapped
  const sig = signToken('u1', 'test-secret').split('.')[1]
  expect(verifyToken(`u2.${sig}`, 'test-secret')).toBeNull()
})

test('lists seeded users and the catalog', async () => {
  const users = await api(inst).get('/dev/users')
  expect(users.body).toHaveLength(10)
  const catalog = await api(inst).get('/catalog')
  expect(catalog.body.map((c: any) => [c.id, c.durationMs])).toEqual([['bbb', 596480], ['ed', 653824]])
})
