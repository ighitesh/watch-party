import { randomUUID } from 'node:crypto'
import { loadConfig, type Config } from '../src/config.ts'
import { startInstance } from '../src/server.ts'
import { createPool } from '../src/db/pool.ts'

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
}
