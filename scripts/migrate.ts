import { createPool } from '../src/db/pool.ts'
import { migrate } from '../src/db/migrate.ts'
import { loadConfig } from '../src/config.ts'

const pool = createPool(loadConfig(process.env).databaseUrl)
try {
  const applied = await migrate(pool, new URL('../migrations', import.meta.url).pathname)
  console.log(applied.length ? `applied: ${applied.join(', ')}` : 'schema up to date')
} finally {
  await pool.end()
}
