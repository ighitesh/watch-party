// Demo grid: host and one guest on app1, two guests on app2. Frames are muted so they start without a click each.

/**
 * @param {URLSearchParams} q the demo page's query (party, invite, host)
 * @returns {{ user: string, src: string }[]}
 */
export function demoFrames(q) {
  const party = q.get('party') ?? '', invite = q.get('invite') ?? '', host = q.get('host') ?? 'u1'
  const guests = ['u1', 'u2', 'u3', 'u4', 'u5'].filter((u) => u !== host).slice(0, 3)
  const seats = [[host, 3001], [guests[0], 3002], [guests[1], 3002], [guests[2], 3001]]
  return seats.map(([user, port]) => {
    const url = new URL(`http://localhost:${port}/p/${encodeURIComponent(party)}`)
    url.search = new URLSearchParams({ invite, as: user, muted: '1', autojoin: '1' }).toString()
    return { user, src: url.href }
  })
}
