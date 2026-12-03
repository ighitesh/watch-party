import type { AddressInfo } from 'node:net'
import type { Config } from './config.ts'
import { buildApp } from './http/app.ts'
import { createPool } from './db/pool.ts'
import { createRedis } from './redis.ts'
import { createPartyService } from './party/service.ts'
import { createBus } from './bus.ts'
import { createGateway } from './gateway/gateway.ts'
import { releaseInstance } from './presence/presence.ts'
import { findDeadInstances, forgetInstance, renewLease } from './presence/lease.ts'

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
  const app = await buildApp({ config, pool, service, redis })
  app.server.on('upgrade', gateway.handleUpgrade)

  /** Frees every seat an instance still holds; pauses parties whose host was there (D16). */
  async function takeOver(instanceId: string) {
    for (const r of await releaseInstance(redis, instanceId)) {
      // One failure must not abandon the rest; anything missed is repaired by pauseHostlessParties on the next sweep.
      try {
        if (r.role === 'HOST') await service.handleHostDisconnected(r.partyId)
        await service.publishPresence(r.partyId)
      } catch (err) {
        logFail(`takeover of party ${r.partyId}`)(err as Error)
      }
    }
  }

  const logFail = (what: string) => (err: Error) => console.error(`${what} failed:`, err.message)

  // A quick restart can come back before its old lease expires, so clear our own leftovers first.
  await takeOver(config.instanceId)
  await renewLease(redis, config.instanceId, config.leaseTtlMs)
  let lastRenewedAt = Date.now()
  const leaseTimer = setInterval(async () => {
    try {
      const startedAt = Date.now()
      const wasAlive = await renewLease(redis, config.instanceId, config.leaseTtlMs)
      if (!wasAlive) {
        console.error(`${config.instanceId}: lease had lapsed (${startedAt - lastRenewedAt} ms since last renewal, ttl ${config.leaseTtlMs} ms); dropping sockets so clients reclaim their seats`)
        gateway.dropAll()
      }
      lastRenewedAt = Date.now()
    } catch (err) {
      logFail('lease renewal')(err as Error)
    }
  }, config.leaseIntervalMs)
  const sweepTimer = setInterval(async () => {
    try {
      for (const dead of await findDeadInstances(redis, config.instanceId)) {
        await takeOver(dead)
        await forgetInstance(redis, dead)
      }
      await service.pauseHostlessParties()
    } catch (err) {
      logFail('sweep')(err as Error)
    }
  }, config.sweepIntervalMs)
  const stopTimers = () => {
    clearInterval(leaseTimer)
    clearInterval(sweepTimer)
  }
  await app.listen({ port: config.port, host: '0.0.0.0' })
  const port = (app.server.address() as AddressInfo).port
  let stopped = false
  const close = async () => {
    if (stopped) return
    stopped = true
    stopTimers()
    await gateway.close()
    await app.close()
    await pool.end()
    redis.disconnect()
    sub.disconnect()
  }
  /** Test hook: die like a killed process: no presence release, no lease renewal, connections just drop. */
  const crash = async () => {
    if (stopped) return
    stopped = true
    stopTimers()
    gateway.crash()
    app.server.closeAllConnections()
    await new Promise((r) => app.server.close(r))
    redis.disconnect()
    sub.disconnect()
    await pool.end()
  }
  return { port, url: `http://localhost:${port}`, config, close, crash }
}
