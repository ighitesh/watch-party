import pg from 'pg'

// BIGINT columns hold epoch ms and versions, all well inside Number's safe range.
pg.types.setTypeParser(pg.types.builtins.INT8, Number)

export function createPool(url: string): pg.Pool {
  const pool = new pg.Pool({ connectionString: url })
  // An idle client dropped by the server (e.g. Postgres restart) is discarded by the pool; log instead of crashing.
  pool.on('error', (err) => console.error('postgres idle client error:', err.message))
  return pool
}
