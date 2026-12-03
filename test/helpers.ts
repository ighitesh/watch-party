import { randomUUID } from 'node:crypto'
import { loadConfig, type Config } from '../src/config.ts'
import { startInstance } from '../src/server.ts'
import { createPool } from '../src/db/pool.ts'
import { createRedis } from '../src/redis.ts'

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    ...loadConfig({
      PORT: '0',
      INSTANCE_ID: `test-${randomUUID().slice(0, 8)}`,
      DATABASE_URL: process.env.DATABASE_URL,
      REDIS_URL: process.env.REDIS_URL,
      TOKEN_SECRET: 'test-secret',
    }),
    ...overrides,
  }
}

export function startTestInstance(overrides: Partial<Config> = {}) {
  return startInstance(testConfig(overrides))
}

export async function resetState() {
  const pool = createPool(process.env.DATABASE_URL!)
  try {
    await pool.query('TRUNCATE parties, participants, playback CASCADE')
  } finally {
    await pool.end()
  }
  const redis = createRedis(process.env.REDIS_URL!)
  await redis.flushdb()
  redis.disconnect()
}

export type ApiResult = { status: number; body: any }

export function api(inst: { url: string }, token?: string) {
  const call = async (method: string, path: string, body?: unknown): Promise<ApiResult> => {
    const headers: Record<string, string> = {}
    if (token) headers.authorization = `Bearer ${token}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    const res = await fetch(`${inst.url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : null }
  }
  return {
    get: (path: string) => call('GET', path),
    post: (path: string, body?: unknown) => call('POST', path, body ?? {}),
  }
}

export async function loginAs(inst: { url: string }, userId: string): Promise<string> {
  const res = await api(inst).post('/dev/login', { userId })
  if (res.status !== 200) throw new Error(`login ${userId} failed: ${res.status}`)
  return res.body.token
}
