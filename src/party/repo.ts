import type pg from 'pg'
import type { PartyStatus, Playback, Role } from '../types.ts'

type Q = pg.Pool | pg.PoolClient

export type PartyRow = {
  id: string
  hostId: string
  contentId: string
  status: PartyStatus
  maxParticipants: number
  inviteToken: string
}

const PARTY_COLS = `id, host_id AS "hostId", content_id AS "contentId", status,
  max_participants AS "maxParticipants", invite_token AS "inviteToken"`
const PLAYBACK_COLS = `status, position_ms AS "positionMs", updated_at AS "updatedAt", version`

export async function insertParty(q: Q, p: PartyRow): Promise<void> {
  await q.query(
    'INSERT INTO parties (id, host_id, content_id, status, max_participants, invite_token) VALUES ($1,$2,$3,$4,$5,$6)',
    [p.id, p.hostId, p.contentId, p.status, p.maxParticipants, p.inviteToken],
  )
}

export async function findParty(q: Q, id: string): Promise<PartyRow | undefined> {
  return (await q.query(`SELECT ${PARTY_COLS} FROM parties WHERE id = $1`, [id])).rows[0]
}

export async function setPartyLive(q: Q, id: string): Promise<void> {
  await q.query(`UPDATE parties SET status = 'LIVE', started_at = now() WHERE id = $1`, [id])
}

// shortcut: scans every playing party on each sweep; fine for a demo, upgrade to a per-instance index when parties number in the thousands.
export async function listPlayingParties(q: Q): Promise<{ id: string; hostId: string }[]> {
  return (await q.query(
    `SELECT p.id, p.host_id AS "hostId" FROM parties p JOIN playback b ON b.party_id = p.id
     WHERE p.status = 'LIVE' AND b.status = 'PLAYING'`,
  )).rows
}

export async function insertParticipant(q: Q, partyId: string, userId: string, role: Role): Promise<void> {
  await q.query(
    'INSERT INTO participants (party_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
    [partyId, userId, role],
  )
}

export async function findParticipantRole(q: Q, partyId: string, userId: string): Promise<Role | undefined> {
  return (await q.query('SELECT role FROM participants WHERE party_id = $1 AND user_id = $2', [partyId, userId])).rows[0]?.role
}

export async function listParticipants(q: Q, partyId: string): Promise<{ userId: string; name: string; role: Role }[]> {
  return (await q.query(
    `SELECT p.user_id AS "userId", u.name, p.role FROM participants p JOIN users u ON u.id = p.user_id
     WHERE p.party_id = $1 ORDER BY p.joined_at, p.user_id`,
    [partyId],
  )).rows
}

export async function userName(q: Q, userId: string): Promise<string | undefined> {
  return (await q.query('SELECT name FROM users WHERE id = $1', [userId])).rows[0]?.name
}

export async function insertPlayback(q: Q, partyId: string, p: Playback): Promise<void> {
  await q.query(
    'INSERT INTO playback (party_id, status, position_ms, updated_at, version) VALUES ($1,$2,$3,$4,$5)',
    [partyId, p.status, p.positionMs, p.updatedAt, p.version],
  )
}

export async function getPlayback(q: Q, partyId: string): Promise<Playback> {
  return (await q.query(`SELECT ${PLAYBACK_COLS} FROM playback WHERE party_id = $1`, [partyId])).rows[0]
}

/** Must run inside a transaction: the row stays locked until COMMIT/ROLLBACK. */
export async function lockPlayback(q: pg.PoolClient, partyId: string): Promise<Playback | undefined> {
  return (await q.query(`SELECT ${PLAYBACK_COLS} FROM playback WHERE party_id = $1 FOR UPDATE`, [partyId])).rows[0]
}

export async function savePlayback(q: Q, partyId: string, p: Playback): Promise<void> {
  await q.query(
    'UPDATE playback SET status = $2, position_ms = $3, updated_at = $4, version = $5 WHERE party_id = $1',
    [partyId, p.status, p.positionMs, p.updatedAt, p.version],
  )
}

export async function inTransaction<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}
