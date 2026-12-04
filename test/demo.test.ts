import { demoFrames } from '../public/demo.js'

test('demo frame URLs encode untrusted query values', () => {
  const evil = '"></iframe><img src=x onerror=alert(1)>'
  const frames = demoFrames(new URLSearchParams({ party: evil, invite: evil, host: evil }))
  expect(frames).toHaveLength(4)
  for (const f of frames) {
    const u = new URL(f.src)
    expect(u.pathname).toBe('/p/' + encodeURIComponent(evil))
    expect(u.searchParams.get('invite')).toBe(evil)
    expect(f.src).not.toContain('"')
    expect(f.src).not.toContain('<')
  }
  expect(frames[0].user).toBe(evil)
})

test('demo grid puts host and one guest on app1, two guests on app2', () => {
  const frames = demoFrames(new URLSearchParams({ party: 'abc', invite: 'xyz', host: 'u1' }))
  expect(frames.map((f) => [f.user, new URL(f.src).port])).toEqual([['u1', '3001'], ['u2', '3002'], ['u3', '3002'], ['u4', '3001']])
  expect(new URL(frames[1].src).searchParams.get('as')).toBe('u2')
})
