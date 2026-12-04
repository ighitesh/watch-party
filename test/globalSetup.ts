import { createPool } from '../src/db/pool.ts'
import { migrate } from '../src/db/migrate.ts'

export default async function setup() {
  const pool = createPool('postgres://watch:watch@localhost:54329/watchparty_test')
  try {
    await migrate(pool, 'migrations')
  } finally {
    await pool.end()
  }
}
