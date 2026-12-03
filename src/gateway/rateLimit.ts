/** Token bucket: `capacity` tokens, refilled continuously at `refillPerSec`. */
export function createTokenBucket(capacity: number, refillPerSec: number, now: () => number) {
  let tokens = capacity
  let last = now()
  return {
    take(): boolean {
      const t = now()
      tokens = Math.min(capacity, tokens + ((t - last) * refillPerSec) / 1000)
      last = t
      if (tokens < 1) return false
      tokens -= 1
      return true
    },
  }
}
