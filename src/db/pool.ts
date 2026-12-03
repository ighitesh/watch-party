import pg from 'pg'

// BIGINT columns hold epoch ms and versions, all well inside Number's safe range.
pg.types.setTypeParser(pg.types.builtins.INT8, Number)

export function createPool(url: string): pg.Pool {
  return new pg.Pool({ connectionString: url })
}
