import { expectedPositionMs, needsSeek } from '../public/sync.js'

const playing = { status: 'PLAYING', positionMs: 1000, updatedAt: 0, version: 1 } as const
const paused = { status: 'PAUSED', positionMs: 1000, updatedAt: 0, version: 1 } as const

test('expected-position math', () => {
  expect(expectedPositionMs(paused, 99999, 0, 596480)).toBe(1000)
  expect(expectedPositionMs(playing, 2500, 0, 596480)).toBe(3500)
  expect(expectedPositionMs(playing, 2500, 500, 596480)).toBe(4000)
  expect(expectedPositionMs(playing, 10_000_000, 0, 596480)).toBe(596480)
  expect(expectedPositionMs(playing, -5000, 0, 596480)).toBe(0)
})

test('drift over 1 s triggers seek', () => {
  expect(needsSeek({ expectedMs: 5000, actualMs: 6001, buffering: false })).toBe(true)
  expect(needsSeek({ expectedMs: 5000, actualMs: 3999, buffering: false })).toBe(true)
  expect(needsSeek({ expectedMs: 5000, actualMs: 5900, buffering: false })).toBe(false)
})

test('drift check ignores buffering', () => {
  expect(needsSeek({ expectedMs: 5000, actualMs: 9000, buffering: true })).toBe(false)
})
