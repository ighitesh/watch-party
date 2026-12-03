import type { Redis } from './redis.ts'
import type { ChannelMessage } from './types.ts'

export type Bus = ReturnType<typeof createBus>
type Handler = (msg: ChannelMessage) => void

const channel = (partyId: string) => `party:${partyId}`

/** Per-party pub/sub. `sub` must be a dedicated connection (Redis puts it in subscriber mode). */
export function createBus(pub: Redis, sub: Redis) {
  const handlers = new Map<string, Set<Handler>>()
  sub.on('message', (ch: string, raw: string) => {
    const set = handlers.get(ch.slice('party:'.length))
    if (!set) return
    const msg = JSON.parse(raw) as ChannelMessage
    for (const h of set) h(msg)
  })
  return {
    async publish(partyId: string, msg: ChannelMessage): Promise<void> {
      await pub.publish(channel(partyId), JSON.stringify(msg))
    },
    async subscribe(partyId: string, handler: Handler): Promise<void> {
      let set = handlers.get(partyId)
      if (!set) handlers.set(partyId, (set = new Set()))
      set.add(handler)
      if (set.size === 1) await sub.subscribe(channel(partyId))
    },
    async unsubscribe(partyId: string, handler: Handler): Promise<void> {
      const set = handlers.get(partyId)
      if (!set?.delete(handler) || set.size > 0) return
      handlers.delete(partyId)
      await sub.unsubscribe(channel(partyId))
    },
  }
}
