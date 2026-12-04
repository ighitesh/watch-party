import { createPool } from '../src/db/pool.ts'
import { migrate } from '../src/db/migrate.ts'

test('applies migrations once, in order', async () => {
  const pool = createPool(process.env.DATABASE_URL!)
  try {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
    expect(await migrate(pool, 'migrations')).toEqual(['001_init.sql', '002_seed_users.sql'])
    expect(await migrate(pool, 'migrations')).toEqual([])
    expect((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(10)
  } finally {
    await pool.end()
  }
})
