import { createTokenBucket } from '../src/gateway/rateLimit.ts'

test('bucket allows burst then refills', () => {
  let t = 0
  const bucket = createTokenBucket(5, 5, () => t)
  expect([1, 2, 3, 4, 5, 6].map(() => bucket.take())).toEqual([true, true, true, true, true, false])
  t += 200 // 5/s refills one token every 200 ms
  expect(bucket.take()).toBe(true)
  expect(bucket.take()).toBe(false)
  t += 10_000 // never more than the burst
  expect([1, 2, 3, 4, 5, 6].map(() => bucket.take()).filter(Boolean)).toHaveLength(5)
})
