import type { Content } from './catalog.ts'

export type Role = 'HOST' | 'GUEST'
export type PartyStatus = 'LOBBY' | 'LIVE'

export type Playback = { status: 'PLAYING' | 'PAUSED'; positionMs: number; updatedAt: number; version: number }

export type ParticipantView = { userId: string; name: string; role: Role; connected: boolean }

export type PartyState = {
  id: string
  hostId: string
  content: Content
  status: PartyStatus
  maxParticipants: number
  inviteUrl?: string
  participants: ParticipantView[]
  playback: Playback
  serverTime: number
}

export type ServerEvent =
  | { type: 'hello'; connId: string; instanceId: string; party: PartyState }
  | { type: 'started'; party: PartyState }
  | { type: 'playback'; playback: Playback; reason: 'host' | 'host_disconnected'; serverTime: number }
  | { type: 'reaction'; emoji: string; userId: string; name: string; serverTime: number }
  | { type: 'presence'; participants: ParticipantView[] }
  | { type: 'error'; code: string; message: string }

export type ChannelMessage = { kind: 'event'; event: ServerEvent } | { kind: 'kick'; connId: string }
