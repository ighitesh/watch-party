import type { Redis } from '../redis.ts'

const aliveKey = (id: string) => `instance:${id}:alive`

/**
 * D16: the instance is alive while this key exists.
 * Returns false when the lease had already lapsed, i.e. other instances may have swept our seats.
 */
export async function renewLease(redis: Redis, instanceId: string, ttlMs: number): Promise<boolean> {
  const res = await redis.multi().set(aliveKey(instanceId), '1', 'PX', ttlMs, 'GET').sadd('instances', instanceId).exec()
  return res?.[0]?.[1] !== null
}

export async function findDeadInstances(redis: Redis, selfId: string): Promise<string[]> {
  const ids = (await redis.smembers('instances')).filter((id) => id !== selfId)
  if (ids.length === 0) return []
  const alive = await redis.mget(ids.map(aliveKey))
  return ids.filter((_, i) => alive[i] === null)
}

export async function forgetInstance(redis: Redis, instanceId: string): Promise<void> {
  await redis.srem('instances', instanceId)
}
