// Smoke test against the running docker compose stack: node scripts/smoke.mjs [drop|crash]
// drop (default): API errors, cross-instance sync, late join, party full (limit 3), reactions + rate limit, host drop and resume, metrics.
// crash: the same, then kills app1 (the host's instance) and waits for the guest on app2 to pause; restarts app1 after.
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
const scenario = process.argv[2]
const tok = Object.fromEntries(await Promise.all(['u1','u2','u3','u4'].map(async (u) => [u, await login(u)])))
const created = (await http(A, 'POST', '/parties', tok.u1, { contentId: 'bbb', maxParticipants: 3 })).body
const id = created.id, invite = new URL(created.inviteUrl).searchParams.get('invite')
await http(A, 'POST', `/parties/${id}/join`, tok.u1, {})
const early = await http(A, 'POST', `/parties/${id}/start`, tok.u1)
log('start before host connects →', early.status, early.body.error?.code)
const host = sock(A, id, tok.u1); await waitFor(() => host.events.find((e) => e.type === 'hello'), 3000, 'host hello')
await http(B, 'POST', `/parties/${id}/join`, tok.u2, { inviteToken: invite })
const g2 = sock(B, id, tok.u2); await waitFor(() => g2.events.find((e) => e.type === 'hello'), 3000, 'g2 hello')
const s = await http(A, 'POST', `/parties/${id}/start`, tok.u1); log('start →', s.status, s.body.playback.status, 'v' + s.body.playback.version)
await waitFor(() => g2.events.find((e) => e.type === 'started'), 2000, 'g2 started'); log('guest on app2 got started')
const t0 = Date.now(); const sk = await http(B, 'POST', `/parties/${id}/playback`, tok.u1, { action: 'seek', positionMs: 60000 })
await waitFor(() => g2.events.find((e) => e.type === 'playback' && e.playback.version === sk.body.playback.version), 2000, 'g2 seek'); log(`seek via app2 reached guest in ${Date.now() - t0} ms`)
const nh = await http(B, 'POST', `/parties/${id}/playback`, tok.u2, { action: 'pause' }); log('guest playback →', nh.status, nh.body.error?.code)
await sleep(3000)
const late = await http(B, 'POST', `/parties/${id}/join`, tok.u3, { inviteToken: invite }); const lp = late.body.playback
log(`late join: snapshot says ${(lp.positionMs + (late.body.serverTime - lp.updatedAt)) / 1000}s (expected ~63s), full=${late.body.full}`)
const g3 = sock(B, id, tok.u3); await waitFor(() => g3.events.find((e) => e.type === 'hello'), 3000, 'g3 hello')
const j4 = await http(A, 'POST', `/parties/${id}/join`, tok.u4, { inviteToken: invite }); log('4th person join full =', j4.body.full)
const g4 = sock(A, id, tok.u4); await waitFor(() => g4.closeCode, 3000, 'g4 close'); log('4th person socket closed', g4.closeCode)
g3.close(); await sleep(500)
const g4b = sock(A, id, tok.u4); await waitFor(() => g4b.events.find((e) => e.type === 'hello'), 3000, 'g4 retry'); log('after u3 left, u4 retry → hello'); g4b.close(); await sleep(300)
for (let i = 0; i < 8; i++) g2.send(JSON.stringify({ type: 'reaction', emoji: '🔥' }))
await sleep(800)
log(`reactions: host saw ${host.events.filter((e) => e.type === 'reaction').length}, guest got ${g2.events.filter((e) => e.type === 'error' && e.code === 'rate_limited').length} rate_limited, guest socket open=${g2.readyState === 1}`)
if (scenario === 'crash') {
  log('killing app1 (host instance)…')
  const { execSync } = await import('node:child_process'); const k0 = Date.now()
  execSync('docker compose kill app1', { cwd: process.cwd(), stdio: 'ignore' })
  const ev = await waitFor(() => g2.events.find((e) => e.type === 'playback' && e.reason === 'host_disconnected'), 40000, 'pause after crash')
  log(`guest on app2 paused (host_disconnected) ${((Date.now() - k0) / 1000).toFixed(1)} s after kill, at ${ev.playback.positionMs / 1000}s; guest socket open=${g2.readyState === 1}`)
  execSync('docker compose start app1', { cwd: process.cwd(), stdio: 'ignore' })
} else {
  host.close()
  const ev = await waitFor(() => g2.events.find((e) => e.type === 'playback' && e.reason === 'host_disconnected'), 3000, 'host drop')
  log(`host closed → guest paused at ${ev.playback.positionMs / 1000}s v${ev.playback.version}`)
  const h2 = sock(A, id, tok.u1); await waitFor(() => h2.events.find((e) => e.type === 'hello'), 3000, 'host back')
  const hp = h2.events.find((e) => e.type === 'hello').party.playback; log(`host back: ${hp.status} at ${hp.positionMs / 1000}s`)
  const pl = await http(A, 'POST', `/parties/${id}/playback`, tok.u1, { action: 'play' }); log('host play →', pl.body.playback.status, pl.body.playback.positionMs / 1000 + 's')
  const m1 = (await http(A, 'GET', '/metrics')).body, m2 = (await http(B, 'GET', '/metrics')).body
  log('metrics equal on both instances:', JSON.stringify(m1) === JSON.stringify(m2))
  h2.close()
}
g2.close(); host.close(); process.exit(0)
