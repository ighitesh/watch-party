import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import type { Redis } from '../redis.ts'
import type { Bus } from '../bus.ts'
import type { Config } from '../config.ts'
import { findContent } from '../catalog.ts'
import { AppError } from '../errors.ts'
import type { ParticipantView, PartyState, Role, ServerEvent } from '../types.ts'
import * as repo from './repo.ts'
import { connectedUsers } from '../presence/presence.ts'

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'

function shortId(): string {
  return [...randomBytes(8)].map((b) => ID_CHARS[b % ID_CHARS.length]).join('')
}

export type PartyServiceDeps = { pool: pg.Pool; redis: Redis; bus: Bus; config: Config; now?: () => number }
export type PartyService = ReturnType<typeof createPartyService>

export function createPartyService(deps: PartyServiceDeps) {
  const { pool, redis, bus, config } = deps
  const now = deps.now ?? Date.now

  async function connectedUserIds(partyId: string): Promise<Set<string>> {
    return new Set((await connectedUsers(redis, partyId)).keys())
  }

  async function participantsView(partyId: string): Promise<ParticipantView[]> {
    const [rows, connected] = await Promise.all([repo.listParticipants(pool, partyId), connectedUserIds(partyId)])
    return rows.map((r) => ({ ...r, connected: connected.has(r.userId) }))
  }

  async function stateFor(party: repo.PartyRow, viewerId: string, q: pg.Pool | pg.PoolClient = pool): Promise<PartyState> {
    const [participants, playback] = await Promise.all([participantsView(party.id), repo.getPlayback(q, party.id)])
    return {
      id: party.id,
      hostId: party.hostId,
      content: findContent(party.contentId)!,
      status: party.status,
      maxParticipants: party.maxParticipants,
      ...(viewerId === party.hostId ? { inviteUrl: `${config.publicBaseUrl}/p/${party.id}?invite=${party.inviteToken}` } : {}),
      participants,
      playback,
      serverTime: now(),
    }
  }

  async function requireParty(partyId: string): Promise<repo.PartyRow> {
    const party = await repo.findParty(pool, partyId)
    if (!party) throw new AppError(404, 'not_found', `no party ${partyId}`)
    return party
  }

  async function publish(partyId: string, event: ServerEvent): Promise<void> {
    await bus.publish(partyId, { kind: 'event', event })
  }

  return {
    publish,

    async publishPresence(partyId: string): Promise<void> {
      await publish(partyId, { type: 'presence', participants: await participantsView(partyId) })
    },

    async create(userId: string, input: { contentId: string; maxParticipants?: number }): Promise<PartyState> {
      if (!findContent(input.contentId)) throw new AppError(400, 'bad_content', `unknown content ${input.contentId}`)
      const party: repo.PartyRow = {
        id: shortId(),
        hostId: userId,
        contentId: input.contentId,
        status: 'LOBBY',
        maxParticipants: input.maxParticipants ?? 10,
        inviteToken: randomBytes(24).toString('base64url'),
      }
      await repo.inTransaction(pool, async (c) => {
        await repo.insertParty(c, party)
        await repo.insertParticipant(c, party.id, userId, 'HOST')
        await repo.insertPlayback(c, party.id, { status: 'PAUSED', positionMs: 0, updatedAt: now(), version: 0 })
      })
      return stateFor(party, userId)
    },

    async join(userId: string, partyId: string, inviteToken?: string): Promise<PartyState & { full: boolean }> {
      const party = await requireParty(partyId)
      const isHost = userId === party.hostId
      if (!isHost && inviteToken !== party.inviteToken) throw new AppError(403, 'bad_invite', 'invalid invitation')
      if (!isHost) await repo.insertParticipant(pool, partyId, userId, 'GUEST')
      const state = await stateFor(party, userId)
      const guestsConnected = state.participants.filter((p) => p.connected && p.role === 'GUEST').length
      const meConnected = state.participants.some((p) => p.userId === userId && p.connected)
      // Hint only: the real check is the atomic claim at WebSocket connect (D6).
      const full = !isHost && !meConnected && guestsConnected >= party.maxParticipants - 1
      return { ...state, full }
    },

    async get(userId: string, partyId: string): Promise<PartyState> {
      const party = await requireParty(partyId)
      if (!(await repo.findParticipantRole(pool, partyId, userId))) throw new AppError(403, 'not_participant', 'not a participant')
      return stateFor(party, userId)
    },

    async membership(partyId: string, userId: string): Promise<{ role: Role; hostId: string; maxParticipants: number } | null> {
      const party = await repo.findParty(pool, partyId)
      const role = party && (await repo.findParticipantRole(pool, partyId, userId))
      return party && role ? { role, hostId: party.hostId, maxParticipants: party.maxParticipants } : null
    },

    participantsView,
  }
}


