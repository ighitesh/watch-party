import type { Redis } from '../redis.ts'
import type { Role } from '../types.ts'

export type PresenceEntry = { connId: string; instanceId: string; role: Role }

const presenceKey = (partyId: string) => `party:${partyId}:presence`
const instanceKey = (instanceId: string) => `instance:${instanceId}:conns`

// The scripts also touch the old instance's index key, which isn't in KEYS: fine on a single Redis, not on Redis Cluster.
const CLAIM = `
local key, user, conn, role, inst, max, party = KEYS[1], ARGV[1], ARGV[2], ARGV[3], ARGV[4], tonumber(ARGV[5]), ARGV[6]
local entry = cjson.encode({connId = conn, instanceId = inst, role = role})
local old = redis.call('HGET', key, user)
if old then
  local o = cjson.decode(old)
  redis.call('SREM', 'instance:' .. o.instanceId .. ':conns', party .. '|' .. user .. '|' .. o.connId)
  redis.call('HSET', key, user, entry)
  redis.call('SADD', KEYS[2], party .. '|' .. user .. '|' .. conn)
  return {'replaced', o.connId}
end
if role ~= 'HOST' then
  local guests = 0
  for _, v in ipairs(redis.call('HVALS', key)) do
    if cjson.decode(v).role ~= 'HOST' then guests = guests + 1 end
  end
  -- max - 1 keeps the host's seat free whether or not the host is connected (D6)
  if guests >= max - 1 then return {'full'} end
end
redis.call('HSET', key, user, entry)
redis.call('SADD', KEYS[2], party .. '|' .. user .. '|' .. conn)
return {'ok'}
`

const RELEASE = `
local cur = redis.call('HGET', KEYS[1], ARGV[1])
if not cur then return false end
local o = cjson.decode(cur)
if o.connId ~= ARGV[2] then return false end
redis.call('HDEL', KEYS[1], ARGV[1])
redis.call('SREM', 'instance:' .. o.instanceId .. ':conns', ARGV[3] .. '|' .. ARGV[1] .. '|' .. ARGV[2])
return o.role
`

export async function claim(
  redis: Redis,
  a: { partyId: string; userId: string; connId: string; role: Role; instanceId: string; max: number },
): Promise<{ status: 'ok' | 'full' | 'replaced'; oldConnId?: string }> {
  const [status, oldConnId] = (await redis.eval(
    CLAIM, 2, presenceKey(a.partyId), instanceKey(a.instanceId),
    a.userId, a.connId, a.role, a.instanceId, a.max, a.partyId,
  )) as [string, string?]
  return status === 'replaced' ? { status, oldConnId } : { status: status as 'ok' | 'full' }
}

export async function release(
  redis: Redis,
  a: { partyId: string; userId: string; connId: string },
): Promise<{ released: boolean; role?: Role }> {
  const role = (await redis.eval(RELEASE, 1, presenceKey(a.partyId), a.userId, a.connId, a.partyId)) as Role | null
  return role ? { released: true, role } : { released: false }
}

export async function connectedUsers(redis: Redis, partyId: string): Promise<Map<string, PresenceEntry>> {
  const all = await redis.hgetall(presenceKey(partyId))
  return new Map(Object.entries(all).map(([userId, v]) => [userId, JSON.parse(v) as PresenceEntry]))
}

export async function currentConnId(redis: Redis, partyId: string, userId: string): Promise<string | null> {
  const raw = await redis.hget(presenceKey(partyId), userId)
  return raw ? (JSON.parse(raw) as PresenceEntry).connId : null
}

export async function isConnected(redis: Redis, partyId: string, userId: string): Promise<boolean> {
  return (await redis.hexists(presenceKey(partyId), userId)) === 1
}

/** Releases every entry the instance still owns (crash sweep and restart cleanup). */
export async function releaseInstance(
  redis: Redis,
  instanceId: string,
): Promise<Array<{ partyId: string; userId: string; role: Role }>> {
  const released: Array<{ partyId: string; userId: string; role: Role }> = []
  for (const member of await redis.smembers(instanceKey(instanceId))) {
    const [partyId, userId, connId] = member.split('|')
    const r = await release(redis, { partyId, userId, connId })
    if (r.released) released.push({ partyId, userId, role: r.role! })
  }
  // Each Release already removes its index member; no DEL, which could drop a member added meanwhile (review 1, M4).
  return released
}
