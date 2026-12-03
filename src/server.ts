import type { AddressInfo } from 'node:net'
import type { Config } from './config.ts'
import { buildApp } from './http/app.ts'
import { createPool } from './db/pool.ts'

export type Instance = {
  port: number
  url: string
  config: Config
  close(): Promise<void>
  crash(): Promise<void>
}

export async function startInstance(config: Config): Promise<Instance> {
  const pool = createPool(config.databaseUrl)
  const app = await buildApp({ config, pool })
  await app.listen({ port: config.port, host: '0.0.0.0' })
  const port = (app.server.address() as AddressInfo).port
  const close = async () => {
    await app.close()
    await pool.end()
  }
  return { port, url: `http://localhost:${port}`, config, close, crash: close }
}
