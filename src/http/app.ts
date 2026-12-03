import Fastify, { type FastifyInstance } from 'fastify'
import swagger from '@fastify/swagger'
import swaggerUi from '@fastify/swagger-ui'
import { verifyToken } from '../auth.ts'
import { AppError } from '../errors.ts'
import { registerRoutes, type RouteDeps } from './routes.ts'

export type AppDeps = RouteDeps

declare module 'fastify' {
  interface FastifyRequest { userId: string }
  interface FastifyInstance { authenticate(req: FastifyRequest): Promise<void> }
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  // No type coercion: "10" is not a position.
  const app = Fastify({ logger: false, ajv: { customOptions: { coerceTypes: false } } })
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

  registerRoutes(app, deps)
  app.get('/health', { schema: { tags: ['ops'] } }, async () => ({ instanceId: deps.config.instanceId }))
  return app
}
