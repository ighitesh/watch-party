// Smoke test against the running docker compose stack: node scripts/smoke.mjs [drop|crash]
// drop (default): API errors, cross-instance sync, late join, party full (limit 3), reactions + rate limit, host drop and resume, metrics.
// crash: the same, then kills app1 (the host's instance) and waits for the guest on app2 to pause; restarts app1 after.
// Every check prints ✓ or ✗; the script exits 1 if any check fails or anything throws.
import WebSocket from 'ws'
const A = 'http://localhost:3001', B = 'http://localhost:3002'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
async function http(base, method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, body: await r.json() }
}
const login = async (u) => (await http(A, 'POST', '/dev/login', null, { userId: u })).body.token
function sock(base, partyId, token) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?partyId=${partyId}&token=${token}`)
  ws.events = []; ws.closeCode = null
  ws.on('message', (d) => ws.events.push(JSON.parse(d)))
  ws.on('close', (c) => { ws.closeCode = c })
  ws.on('error', () => {})
  return ws
}
async function waitFor(fn, ms, what) { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(100) } throw new Error('timeout: ' + what) }
const failures = []
function check(label, ok, detail = '') {
  log(`${ok ? '✓' : '✗'} ${label}${detail ? ` (${detail})` : ''}`)
  if (!ok) failures.push(label)
}
const scenario = process.argv[2] ?? 'drop'
const socks = []
const open = (...a) => { const ws = sock(...a); socks.push(ws); return ws }
const hello = (ws, what) => waitFor(() => ws.events.find((e) => e.type === 'hello'), 3000, what)
let killed = false
try {
  const tok = Object.fromEntries(await Promise.all(['u1', 'u2', 'u3', 'u4'].map(async (u) => [u, await login(u)])))
  const created = await http(A, 'POST', '/parties', tok.u1, { contentId: 'bbb', maxParticipants: 3 })
  check('create party → 201 LOBBY', created.status === 201 && created.body.status === 'LOBBY', `${created.status}`)
  const id = created.body.id, invite = new URL(created.body.inviteUrl).searchParams.get('invite')
  const hj = await http(A, 'POST', `/parties/${id}/join`, tok.u1, {})
  check('host joins without invite → 200', hj.status === 200, `${hj.status}`)
  const early = await http(A, 'POST', `/parties/${id}/start`, tok.u1)
  check('start before host connects → 409 host_not_connected', early.status === 409 && early.body.error?.code === 'host_not_connected', `${early.status} ${early.body.error?.code}`)

  const host = open(A, id, tok.u1); await hello(host, 'host hello')
  const gj = await http(B, 'POST', `/parties/${id}/join`, tok.u2, { inviteToken: invite })
  check('guest joins on app2 with invite → 200', gj.status === 200 && gj.body.full === false, `${gj.status} full=${gj.body.full}`)
  const g2 = open(B, id, tok.u2); await hello(g2, 'g2 hello')
  const st = await http(A, 'POST', `/parties/${id}/start`, tok.u1)
  check('start → 200 PLAYING v1', st.status === 200 && st.body.playback?.status === 'PLAYING' && st.body.playback?.version === 1, `${st.status} ${st.body.playback?.status} v${st.body.playback?.version}`)
  await waitFor(() => g2.events.find((e) => e.type === 'started'), 2000, 'guest on app2 gets started')
  check('guest on app2 gets started', true)

  const t0 = Date.now()
  const sk = await http(B, 'POST', `/parties/${id}/playback`, tok.u1, { action: 'seek', positionMs: 60000 })
  check('host seek via app2 → 200 v2', sk.status === 200 && sk.body.playback?.version === 2, `${sk.status} v${sk.body.playback?.version}`)
  await waitFor(() => g2.events.find((e) => e.type === 'playback' && e.playback.version === 2), 2000, 'seek reaches guest')
  const ms = Date.now() - t0
  check('seek reaches the guest within 500 ms', ms < 500, `${ms} ms`)
  const nh = await http(B, 'POST', `/parties/${id}/playback`, tok.u2, { action: 'pause' })
  check('guest playback → 403 not_host', nh.status === 403 && nh.body.error?.code === 'not_host', `${nh.status} ${nh.body.error?.code}`)

  await sleep(3000)
  const late = await http(B, 'POST', `/parties/${id}/join`, tok.u3, { inviteToken: invite })
  const lp = late.body.playback
  const pos = (lp.positionMs + (late.body.serverTime - lp.updatedAt)) / 1000
  check('late joiner lands at the party position (~63 s)', late.status === 200 && pos > 62.5 && pos < 64.5 && late.body.full === false, `${pos.toFixed(2)} s`)
  const g3 = open(B, id, tok.u3); await hello(g3, 'g3 hello')

  const j4 = await http(A, 'POST', `/parties/${id}/join`, tok.u4, { inviteToken: invite })
  check('fourth person in a 3-seat party: join says full', j4.status === 200 && j4.body.full === true, `full=${j4.body.full}`)
  const g4 = open(A, id, tok.u4); await waitFor(() => g4.closeCode, 3000, 'g4 close')
  check('fourth person socket closed with 4003', g4.closeCode === 4003, `${g4.closeCode}`)
  g3.close(); await sleep(500)
  const g4b = open(A, id, tok.u4); await hello(g4b, 'u4 retry after a seat freed up')
  check('after a guest leaves, the fourth person gets in', true)
  g4b.close(); await sleep(300)

  for (let i = 0; i < 8; i++) g2.send(JSON.stringify({ type: 'reaction', emoji: '🔥' }))
  await sleep(800)
  const seen = host.events.filter((e) => e.type === 'reaction').length
  const limited = g2.events.filter((e) => e.type === 'error' && e.code === 'rate_limited').length
  check('8 quick reactions: ~5 delivered across instances, the rest rate_limited, socket open',
    seen >= 5 && seen <= 6 && seen + limited === 8 && g2.readyState === WebSocket.OPEN, `delivered ${seen}, rate_limited ${limited}`)

  if (scenario === 'crash') {
    log('killing app1 (host instance)…')
    const { execSync } = await import('node:child_process'); const k0 = Date.now()
    execSync('docker compose kill app1', { cwd: process.cwd(), stdio: 'ignore' }); killed = true
    const ev = await waitFor(() => g2.events.find((e) => e.type === 'playback' && e.reason === 'host_disconnected'), 40000, 'pause after crash')
    const secs = (Date.now() - k0) / 1000
    check('host instance killed: guest on app2 paused within 30 s, still connected', secs < 30 && g2.readyState === WebSocket.OPEN, `${secs.toFixed(1)} s`)
  } else {
    host.close()
    const ev = await waitFor(() => g2.events.find((e) => e.type === 'playback' && e.reason === 'host_disconnected'), 3000, 'host drop')
    check('host closes: guest paused (host_disconnected)', ev.playback.status === 'PAUSED', `${ev.playback.positionMs / 1000} s v${ev.playback.version}`)
    const h2 = open(A, id, tok.u1); await hello(h2, 'host back')
    const hp = h2.events.find((e) => e.type === 'hello').party.playback
    check('host comes back paused at the same position', hp.status === 'PAUSED' && hp.positionMs === ev.playback.positionMs, `${hp.status} ${hp.positionMs / 1000} s`)
    const pl = await http(A, 'POST', `/parties/${id}/playback`, tok.u1, { action: 'play' })
    check('host play resumes from that position', pl.status === 200 && pl.body.playback?.status === 'PLAYING' && pl.body.playback?.positionMs === ev.playback.positionMs, `${pl.status} ${pl.body.playback?.positionMs / 1000} s`)
    const m1 = await http(A, 'GET', '/metrics'), m2 = await http(B, 'GET', '/metrics')
    check('GET /metrics → 200 on both instances', m1.status === 200 && m2.status === 200, `${m1.status}/${m2.status}`)
    check('metrics agree across instances and counted this run', JSON.stringify(m1.body) === JSON.stringify(m2.body) && m1.body.partiesCreated >= 1 && m1.body.playbackCommands >= 2)
  }
} catch (err) {
  check(`no errors or timeouts`, false, err.message)
} finally {
  for (const ws of socks) ws.close()
  if (killed) (await import('node:child_process')).execSync('docker compose start app1', { cwd: process.cwd(), stdio: 'ignore' })
}
log(failures.length ? `FAILED: ${failures.length} check(s): ${failures.join('; ')}` : 'all checks passed')
process.exit(failures.length ? 1 : 0)
