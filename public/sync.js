// Playback math shared by the server (imported from TypeScript) and the browser.

/** @typedef {{ status: 'PLAYING' | 'PAUSED', positionMs: number, updatedAt: number, version: number }} Playback */

/**
 * Where the party should be now, given the last snapshot.
 * @param {Playback} playback
 * @param {number} nowMs local clock
 * @param {number} offsetMs server clock minus local clock
 * @param {number} durationMs
 * @returns {number}
 */
export function expectedPositionMs(playback, nowMs, offsetMs, durationMs) {
  const pos = playback.status === 'PLAYING'
    ? playback.positionMs + (nowMs + offsetMs - playback.updatedAt)
    : playback.positionMs
  return Math.max(0, Math.min(pos, durationMs))
}

/**
 * Seek only when off by more than the tolerance, and never while buffering (D10).
 * @param {{ expectedMs: number, actualMs: number, buffering: boolean, toleranceMs?: number }} a
 * @returns {boolean}
 */
export function needsSeek({ expectedMs, actualMs, buffering, toleranceMs = 1000 }) {
  return !buffering && Math.abs(actualMs - expectedMs) > toleranceMs
}

/**
 * Should the local player be playing? Not once the party has reached the end: play() on ended
 * media restarts it from 0. Not on a page the server stopped (replaced, full, not allowed).
 * @param {{ status: 'PLAYING' | 'PAUSED', expectedMs: number, durationMs: number, stopped: boolean }} a
 * @returns {boolean}
 */
export function shouldPlay({ status, expectedMs, durationMs, stopped }) {
  return !stopped && status === 'PLAYING' && expectedMs < durationMs - 250
}
