import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { signToken } from '../auth.ts'
import { CATALOG } from '../catalog.ts'
import { readMetrics } from '../metrics.ts'
import { AppError } from '../errors.ts'
import type { Config } from '../config.ts'
import type { Redis } from '../redis.ts'
import type { PartyService, PlaybackCommand } from '../party/service.ts'

export type RouteDeps = { config: Config; pool: pg.Pool; service: PartyService; redis: Redis }

const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } as const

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

  // UI pages (static files from public/)
  app.get('/p/:id', { schema: { hide: true } }, (_req, reply) => reply.sendFile('party.html'))
  app.get('/demo', { schema: { hide: true } }, (_req, reply) => reply.sendFile('demo.html'))

  app.get('/metrics', { schema: { tags: ['ops'], summary: 'Feature metrics, shared by all instances' } }, async () => readMetrics(deps.redis))

  app.get('/catalog', { schema: { tags: ['catalog'], summary: 'List movies' } }, async () => CATALOG)

  const authed = { preHandler: app.authenticate }
  const secured = { tags: ['parties'], security: [{ bearerAuth: [] }] }

  app.post<{ Body: { contentId: string; maxParticipants?: number } }>('/parties', {
    ...authed,
    schema: {
      ...secured,
      summary: 'Create a party (caller becomes host)',
      body: {
        type: 'object',
        required: ['contentId'],
        properties: {
          contentId: { type: 'string', examples: ['bbb'] },
          maxParticipants: { type: 'integer', minimum: 2, maximum: 50, default: 10 },
        },
      },
    },
  }, async (req, reply) => {
    reply.status(201)
    return deps.service.create(req.userId, { contentId: req.body.contentId, maxParticipants: req.body.maxParticipants })
  })

  app.post<{ Params: { id: string }; Body: { inviteToken?: string } }>('/parties/:id/join', {
    ...authed,
    // The host may omit the body entirely (C8).
    preValidation: async (req) => { req.body ??= {} },
    schema: {
      ...secured,
      summary: 'Join (idempotent; call on every link open)',
      params: idParams,
      body: { type: 'object', properties: { inviteToken: { type: 'string' } } },
    },
  }, async (req) => deps.service.join(req.userId, req.params.id, req.body.inviteToken))

  app.get<{ Params: { id: string } }>('/parties/:id', {
    ...authed,
    schema: { ...secured, summary: 'Current party state (resync snapshot)', params: idParams },
  }, async (req) => deps.service.get(req.userId, req.params.id))

  app.post<{ Params: { id: string } }>('/parties/:id/start', {
    ...authed,
    schema: { ...secured, summary: 'Start the party (host; host must be connected)', params: idParams },
  }, async (req) => deps.service.start(req.userId, req.params.id))

  app.post<{ Params: { id: string }; Body: PlaybackCommand }>('/parties/:id/playback', {
    ...authed,
    schema: {
      ...secured,
      summary: 'Play, pause or seek (host; host must be connected)',
      params: idParams,
      body: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['play', 'pause', 'seek'] },
          positionMs: { type: 'integer', minimum: 0, description: 'required for seek; ignored for play/pause' },
        },
        if: { properties: { action: { const: 'seek' } } },
        then: { required: ['positionMs'] },
      },
    },
  }, async (req) => deps.service.playback(req.userId, req.params.id, req.body))
}
