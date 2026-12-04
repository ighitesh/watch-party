import Fastify, { type FastifyInstance } from 'fastify'
import swagger from '@fastify/swagger'
import swaggerUi from '@fastify/swagger-ui'
import fastifyStatic from '@fastify/static'
import { resolve } from 'node:path'
import { verifyToken } from '../auth.ts'
import { AppError } from '../errors.ts'
import { registerRoutes, type RouteDeps } from './routes.ts'

export type AppDeps = RouteDeps

declare module 'fastify' {
  interface FastifyRequest { userId: string }
  interface FastifyInstance { authenticate(req: FastifyRequest): Promise<void> }
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  // No type coercion: "10" is not a position. Request logs (method, url, status, response time) only when asked for.
  const app = Fastify({ logger: deps.config.logRequests ? { level: 'info' } : false, ajv: { customOptions: { coerceTypes: false } } })
  await app.register(swagger, {
    openapi: {
      info: { title: 'Watch Party API', version: '0.1.0' },
      components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } },
    },
  })
  await app.register(swaggerUi, { routePrefix: '/docs' })

  app.decorateRequest('userId', '')
  app.decorate('authenticate', async (req: import('fastify').FastifyRequest) => {
    const header = req.headers.authorization ?? ''
    const userId = header.startsWith('Bearer ') ? verifyToken(header.slice(7), deps.config.tokenSecret) : null
    if (!userId) throw new AppError(401, 'unauthorized', 'missing or invalid token')
    req.userId = userId
  })
  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: { code: err.code, message: err.message } })
    if (err.validation) return reply.status(400).send({ error: { code: 'bad_request', message: err.message } })
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: { code: 'bad_request', message: err.message } })
    app.log.error(err)
    return reply.status(500).send({ error: { code: 'internal', message: 'internal error' } })
  })

  // The UI and the movies (range requests are built in). The media folder may not exist until `npm run movies`.
  await app.register(fastifyStatic, { root: resolve(import.meta.dirname, '../../public'), prefix: '/' })
  // Silent: the player fetches each movie in many range chunks, which would drown out the API requests in the log.
  await app.register(fastifyStatic, { root: resolve(deps.config.mediaDir), prefix: '/media/', decorateReply: false, logLevel: 'silent' })

  registerRoutes(app, deps)
  app.get('/health', { schema: { tags: ['ops'] } }, async () => ({ instanceId: deps.config.instanceId }))
  return app
}
