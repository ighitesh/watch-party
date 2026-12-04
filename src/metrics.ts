import type { Redis } from './redis.ts'

export const METRICS = ['partiesCreated', 'partiesStarted', 'joins', 'reactions', 'playbackCommands', 'hostDisconnects'] as const
export type MetricName = (typeof METRICS)[number]

/** D13: one Redis hash, so every instance adds to the same totals. Best-effort: never throws. */
export async function incr(redis: Redis, name: MetricName): Promise<void> {
  try {
    await redis.hincrby('metrics', name, 1)
  } catch (err) {
    console.error(`metrics: could not count ${name}:`, (err as Error).message)
  }
}

export async function readMetrics(redis: Redis): Promise<Record<MetricName, number> & { activeConnections: number }> {
  const raw = await redis.hgetall('metrics')
  const counters = Object.fromEntries(METRICS.map((m) => [m, Number(raw[m] ?? 0)])) as Record<MetricName, number>
  let activeConnections = 0
  let cursor = '0'
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', 'party:*:presence', 'COUNT', 200)
    cursor = next
    for (const key of keys) activeConnections += await redis.hlen(key)
  } while (cursor !== '0')
  return { ...counters, activeConnections }
}
