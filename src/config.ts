export type Config = {
  port: number
  instanceId: string
  databaseUrl: string
  redisUrl: string
  tokenSecret: string
  publicBaseUrl: string
  mediaDir: string
  heartbeatIntervalMs: number
  heartbeatTimeoutMs: number
  leaseIntervalMs: number
  leaseTtlMs: number
  sweepIntervalMs: number
  reactionBurst: number
  reactionPerSec: number
  logRequests: boolean
}

function num(value: string | undefined, fallback: number): number {
  return value === undefined || value === '' ? fallback : Number(value)
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const port = num(env.PORT, 3001)
  return {
    port,
    instanceId: env.INSTANCE_ID ?? 'local',
    databaseUrl: env.DATABASE_URL ?? 'postgres://watch:watch@localhost:54329/watchparty',
    redisUrl: env.REDIS_URL ?? 'redis://localhost:63799/0',
    tokenSecret: env.TOKEN_SECRET ?? 'dev-secret',
    publicBaseUrl: env.PUBLIC_BASE_URL ?? `http://localhost:${port}`,
    mediaDir: env.MEDIA_DIR ?? './media',
    heartbeatIntervalMs: num(env.HEARTBEAT_INTERVAL_MS, 5000),
    heartbeatTimeoutMs: num(env.HEARTBEAT_TIMEOUT_MS, 15000),
    leaseIntervalMs: num(env.LEASE_INTERVAL_MS, 5000),
    leaseTtlMs: num(env.LEASE_TTL_MS, 15000),
    sweepIntervalMs: num(env.SWEEP_INTERVAL_MS, 5000),
    reactionBurst: 5,
    reactionPerSec: 5,
    logRequests: env.LOG_REQUESTS === '1',
  }
}
