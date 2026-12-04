import { createPool } from '../src/db/pool.ts'

test('a dropped idle connection does not crash the process', async () => {
  const pool = createPool(process.env.DATABASE_URL!)
  const admin = createPool(process.env.DATABASE_URL!)
  try {
    const pid = (await pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid // client goes back to the pool idle
    await admin.query('SELECT pg_terminate_backend($1)', [pid]) // what a Postgres restart does
    await new Promise((r) => setTimeout(r, 200))
    expect((await pool.query('SELECT 1 AS ok')).rows[0].ok).toBe(1)
  } finally {
    await pool.end()
    await admin.end()
  }
})
