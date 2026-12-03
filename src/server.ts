import type { AddressInfo } from 'node:net'
import type { Config } from './config.ts'
import { buildApp } from './http/app.ts'
import { createPool } from './db/pool.ts'
import { createRedis } from './redis.ts'
import { createPartyService } from './party/service.ts'
import { createBus } from './bus.ts'
import { createGateway } from './gateway/gateway.ts'

export type Instance = {
  port: number
  url: string
  config: Config
  close(): Promise<void>
  crash(): Promise<void>
}

export async function startInstance(config: Config): Promise<Instance> {
  const pool = createPool(config.databaseUrl)
  const redis = createRedis(config.redisUrl)
  const sub = createRedis(config.redisUrl)
  const bus = createBus(redis, sub)
  const service = createPartyService({ pool, redis, bus, config })
  const gateway = createGateway({ service, redis, bus, config, onHostDisconnected: (partyId) => service.handleHostDisconnected(partyId) })
  const app = await buildApp({ config, pool, service })
  app.server.on('upgrade', gateway.handleUpgrade)
  await app.listen({ port: config.port, host: '0.0.0.0' })
  const port = (app.server.address() as AddressInfo).port
  const close = async () => {
    await gateway.close()
    await app.close()
    await pool.end()
    redis.disconnect()
    sub.disconnect()
  }
  return { port, url: `http://localhost:${port}`, config, close, crash: close }
}
