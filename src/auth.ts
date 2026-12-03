import { createHmac, timingSafeEqual } from 'node:crypto'

// shortcut: dev token is "<userId>.<hmac>" with no expiry, upgrade to a real identity provider's JWT.
function sign(userId: string, secret: string): string {
  return createHmac('sha256', secret).update(userId).digest('base64url')
}

export function signToken(userId: string, secret: string): string {
  return `${userId}.${sign(userId, secret)}`
}

export function verifyToken(token: string, secret: string): string | null {
  const dot = token.lastIndexOf('.')
  if (dot <= 0) return null
  const userId = token.slice(0, dot)
  const given = Buffer.from(token.slice(dot + 1))
  const expected = Buffer.from(sign(userId, secret))
  return given.length === expected.length && timingSafeEqual(given, expected) ? userId : null
}
