import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { signToken } from '../auth.ts'
import { CATALOG } from '../catalog.ts'
import { AppError } from '../errors.ts'
import type { Config } from '../config.ts'

export type RouteDeps = { config: Config; pool: pg.Pool }

export function registerRoutes(app: FastifyInstance, deps: RouteDeps) {
  app.post<{ Body: { userId: string } }>('/dev/login', {
    schema: {
      tags: ['dev'],
      summary: 'Get a token for a seeded user (dev only)',
      body: { type: 'object', required: ['userId'], properties: { userId: { type: 'string', examples: ['u1'] } } },
    },
  }, async (req) => {
    const { rows } = await deps.pool.query('SELECT id, name, subscribed FROM users WHERE id = $1', [req.body.userId])
    if (!rows[0]) throw new AppError(404, 'unknown_user', `no user ${req.body.userId}`)
    return { token: signToken(rows[0].id, deps.config.tokenSecret), user: rows[0] }
  })

  app.get('/dev/users', { schema: { tags: ['dev'], summary: 'List seeded users' } }, async () =>
    (await deps.pool.query('SELECT id, name, subscribed FROM users ORDER BY length(id), id')).rows)

  app.get('/catalog', { schema: { tags: ['catalog'], summary: 'List movies' } }, async () => CATALOG)
}
