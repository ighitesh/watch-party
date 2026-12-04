import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import type { Redis } from '../redis.ts'
import type { Bus } from '../bus.ts'
import type { Config } from '../config.ts'
import { findContent } from '../catalog.ts'
import { AppError } from '../errors.ts'
import type { ParticipantView, PartyState, Playback, Role, ServerEvent } from '../types.ts'

export type PlaybackCommand = { action: 'play' | 'pause' | 'seek'; positionMs?: number }
import * as repo from './repo.ts'
import { incr } from '../metrics.ts'
import { connectedUsers, isConnected } from '../presence/presence.ts'
import { expectedPositionMs } from '../../public/sync.js'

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

  /** `playback` overrides the stored snapshot, so a command returns the state it wrote, not a later one. */
  async function stateFor(party: repo.PartyRow, viewerId: string, playbackOverride?: Playback): Promise<PartyState> {
    const [participants, playback] = await Promise.all([participantsView(party.id), playbackOverride ?? repo.getPlayback(pool, party.id)])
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

  /** Runs `fn` with the party's playback row locked, after the checks every host command shares (D17). */
  async function underHostLock<T>(party: repo.PartyRow, fn: (c: pg.PoolClient, current: Playback, status: repo.PartyRow['status']) => Promise<T>): Promise<T> {
    return repo.inTransaction(pool, async (c) => {
      const current = (await repo.lockPlayback(c, party.id))!
      const { status } = (await repo.findParty(c, party.id))!
      return fn(c, current, status)
    })
  }

  async function requireHostConnected(party: repo.PartyRow) {
    // Checked inside the playback lock: a concurrent host drop either sees our write or we see the host gone.
    if (!(await isConnected(redis, party.id, party.hostId))) throw new AppError(409, 'host_not_connected', 'the host is not connected')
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
      await incr(redis, 'partiesCreated')
      return stateFor(party, userId)
    },

    async join(userId: string, partyId: string, inviteToken?: string): Promise<PartyState & { full: boolean }> {
      const party = await requireParty(partyId)
      const isHost = userId === party.hostId
      if (!isHost && inviteToken !== party.inviteToken) throw new AppError(403, 'bad_invite', 'invalid invitation')
      if (!isHost) await repo.insertParticipant(pool, partyId, userId, 'GUEST')
      await incr(redis, 'joins') // every link open, refreshes included (C12)
      const state = await stateFor(party, userId)
      const guestsConnected = state.participants.filter((p) => p.connected && p.role === 'GUEST').length
      const meConnected = state.participants.some((p) => p.userId === userId && p.connected)
      // Hint only: the real check is the atomic claim at WebSocket connect (D6).
      const full = !isHost && !meConnected && guestsConnected >= party.maxParticipants - 1
      return { ...state, full }
    },

    async start(userId: string, partyId: string): Promise<PartyState> {
      const party = await requireParty(partyId)
      if (userId !== party.hostId) throw new AppError(403, 'not_host', 'only the host can start the party')
      await underHostLock(party, async (c, current, status) => {
        if (status === 'LIVE') throw new AppError(409, 'already_live', 'the party is already live')
        await requireHostConnected(party)
        await repo.setPartyLive(c, party.id)
        await repo.savePlayback(c, party.id, { status: 'PLAYING', positionMs: 0, updatedAt: now(), version: current.version + 1 })
      })
      const live = { ...party, status: 'LIVE' as const }
      await publish(partyId, { type: 'started', party: await stateFor(live, '') })
      await incr(redis, 'partiesStarted')
      return stateFor(live, userId)
    },

    async playback(userId: string, partyId: string, cmd: PlaybackCommand): Promise<PartyState> {
      const party = await requireParty(partyId)
      if (userId !== party.hostId) throw new AppError(403, 'not_host', 'only the host controls playback')
      const { durationMs } = findContent(party.contentId)!
      if (cmd.action === 'seek' && cmd.positionMs! > durationMs) throw new AppError(400, 'bad_request', `positionMs must be at most ${durationMs}`)
      const changed = await underHostLock(party, async (c, current, status) => {
        if (status !== 'LIVE') throw new AppError(409, 'party_not_live', 'the party has not started')
        await requireHostConnected(party)
        const t = now()
        if ((cmd.action === 'play' && current.status === 'PLAYING') || (cmd.action === 'pause' && current.status === 'PAUSED')) return null
        const next: Playback = {
          status: cmd.action === 'seek' ? current.status : cmd.action === 'play' ? 'PLAYING' : 'PAUSED',
          // play/pause use the server's position (C2); only seek takes one from the host
          positionMs: cmd.action === 'seek' ? cmd.positionMs! : expectedPositionMs(current, t, 0, durationMs),
          updatedAt: t,
          version: current.version + 1,
        }
        await repo.savePlayback(c, party.id, next)
        return next
      })
      if (changed) {
        await publish(partyId, { type: 'playback', playback: changed, reason: 'host', serverTime: now() })
        await incr(redis, 'playbackCommands')
      }
      return stateFor({ ...party, status: 'LIVE' }, userId, changed ?? undefined)
    },

    /** D8: pause at the computed position when the host's live connection is gone. Idempotent. */
    async handleHostDisconnected(partyId: string, opts: { onlyIfHostAbsent?: boolean } = {}): Promise<void> {
      const party = await repo.findParty(pool, partyId)
      if (!party) return
      const { durationMs } = findContent(party.contentId)!
      const paused = await underHostLock(party, async (c, current, status) => {
        if (status !== 'LIVE' || current.status === 'PAUSED') return null
        if (opts.onlyIfHostAbsent && (await isConnected(redis, partyId, party.hostId))) return null
        const t = now()
        const next: Playback = { status: 'PAUSED', positionMs: expectedPositionMs(current, t, 0, durationMs), updatedAt: t, version: current.version + 1 }
        await repo.savePlayback(c, partyId, next)
        return next
      })
      if (paused) {
        await publish(partyId, { type: 'playback', playback: paused, reason: 'host_disconnected', serverTime: now() })
        await incr(redis, 'hostDisconnects')
      }
    },

    /** Sweep-time repair (review 2): enforce "playing implies the host is present" for every party. */
    async pauseHostlessParties(): Promise<void> {
      for (const { id, hostId } of await repo.listPlayingParties(pool)) {
        if (await isConnected(redis, id, hostId)) continue
        await this.handleHostDisconnected(id, { onlyIfHostAbsent: true }).catch((err: Error) =>
          console.error(`pausing hostless party ${id} failed:`, err.message))
      }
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


