import { expectedPositionMs, needsSeek, shouldPlay } from '/sync.js'

const $ = (id) => document.getElementById(id)
const q = new URLSearchParams(location.search)
const partyId = location.pathname.split('/')[2]
const invite = q.get('invite')
const video = $('video')
const EMOJIS = ['👍', '😂', '😮', '😢', '❤️', '🔥']
const BACKOFF = [1000, 2000, 4000, 8000, 10000]

// Token lives in memory only: same-origin frames of the demo grid share sessionStorage and would overwrite each other.
let token = null
let userId = q.get('as')
let party = null // latest PartyState
let snap = null // highest-version playback snapshot
let offset = 0 // server clock minus local clock
let ws = null
let attempt = 0
let buffering = false
let connState = 'not joined'
let stopped = false // the server closed us for good (4001/4003/4004) until the user joins again

if (q.get('muted')) video.muted = true
if (window.top !== window) document.body.classList.add('embedded')

const fmt = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
const isHost = () => party && party.hostId === userId

function banner(text) {
  $('banner').textContent = text ?? ''
  $('banner').hidden = !text
}

async function call(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await res.json()
  if (!res.ok) throw Object.assign(new Error(json.error?.message ?? res.statusText), { code: json.error?.code })
  return json
}

// ---------- state ----------
function applyParty(p) {
  const started = party?.status === 'LOBBY' && p.status === 'LIVE'
  party = p
  if (!video.src.endsWith(p.content.url)) video.src = p.content.url
  $('title').textContent = p.content.title
  $('seek').max = p.content.durationMs
  renderPeople(p.participants)
  applyPlayback(p.playback, p.serverTime, started)
}

function applyPlayback(pb, serverTime, force = false) {
  if (snap && pb.version < snap.version && !force) return
  snap = pb
  offset = serverTime - Date.now()
  drive()
}

function expected() {
  return expectedPositionMs(snap, Date.now(), offset, party.content.durationMs)
}

/** Make the player match the snapshot. Called on every update and once a second. */
function drive() {
  if (!party || !snap) return
  if (stopped) { if (!video.paused) video.pause(); return }
  const live = party.status === 'LIVE'
  $('cover').hidden = live && connState === 'connected'
  $('startBtn').hidden = !(isHost() && !live && connState === 'connected')
  $('coverText').textContent = !live
    ? isHost() ? 'Everyone in the lobby will start together.' : 'Waiting for the host to start the party.'
    : $('coverText').textContent
  if (!live) return
  const exp = expected()
  if (shouldPlay({ status: snap.status, expectedMs: exp, durationMs: party.content.durationMs, stopped })) {
    if (video.paused) video.play().catch(() => banner('Click the video to allow playback.'))
  } else if (!video.paused) video.pause()
  const waiting = buffering || video.readyState < 3
  if (needsSeek({ expectedMs: exp, actualMs: video.currentTime * 1000, buffering: waiting })) video.currentTime = exp / 1000
}

function renderStats() {
  $('conn').textContent = connState
  if (!party || !snap) return
  const exp = expected()
  const act = video.currentTime * 1000
  const drift = act - exp
  $('ver').textContent = `v${snap.version} ${snap.status === 'PLAYING' ? 'playing' : 'paused'}`
  $('expected').textContent = fmt(exp)
  $('actual').textContent = buffering ? `${fmt(act)} (buffering)` : fmt(act)
  $('drift').textContent = `${drift >= 0 ? '+' : ''}${(drift / 1000).toFixed(2)} s`
  $('drift').className = Math.abs(drift) > 1000 && !buffering ? 'bad' : ''
  if (document.activeElement !== $('seek')) $('seek').value = exp
}

function renderPeople(list) {
  $('people').innerHTML = list.map((p) =>
    `<li class="${p.connected ? 'on' : ''}">${p.name}${p.role === 'HOST' ? ' (host)' : ''}${p.userId === userId ? ' (you)' : ''}</li>`).join('')
  if (party) party.participants = list
  const host = list.find((p) => p.role === 'HOST')
  if (party?.status === 'LIVE' && host && !host.connected && !isHost()) banner('The host disconnected. The party is paused until they come back.')
  else if ($('banner').dataset.kind !== 'sticky') banner(null)
}

// ---------- realtime ----------
function connect() {
  connState = attempt ? 'reconnecting' : 'connecting'
  ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws?partyId=${partyId}&token=${encodeURIComponent(token)}`)
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.type === 'hello') {
      attempt = 0
      connState = 'connected'
      document.body.dataset.instance = m.instanceId
      $('tag').textContent = `${m.instanceId}`
      applyParty(m.party)
    } else if (m.type === 'started') applyParty(m.party)
    else if (m.type === 'playback') applyPlayback(m.playback, m.serverTime)
    else if (m.type === 'presence') renderPeople(m.participants)
    else if (m.type === 'reaction') floatReaction(m)
    else if (m.type === 'error') banner(m.code === 'rate_limited' ? 'Slow down: reactions are limited to five a second.' : m.message)
    renderStats()
  }
  ws.onclose = (e) => {
    ws = null
    const sticky = (text) => { $('banner').dataset.kind = 'sticky'; banner(text) }
    if ([4001, 4003, 4004].includes(e.code)) { stopped = true; video.pause() }
    if (e.code === 4001) { connState = 'opened elsewhere'; return sticky('This party is open in another tab or device, so this one stopped.') }
    if (e.code === 4003) {
      connState = 'party full'
      $('cover').hidden = false
      $('coverText').textContent = 'The party is full. A seat frees up when someone leaves.'
      $('joinBtn').hidden = false
      $('joinBtn').textContent = 'Try again'
      return
    }
    if (e.code === 4004) { connState = 'not allowed'; return sticky('You are not a participant of this party. Open the invite link again.') }
    const delay = BACKOFF[Math.min(attempt, BACKOFF.length - 1)]
    attempt += 1
    connState = `reconnecting in ${delay / 1000} s`
    setTimeout(async () => { await resync().catch(() => {}); connect() }, delay)
  }
}

async function resync() {
  if (token && !stopped) applyParty(await call('GET', `/parties/${partyId}`))
}

function floatReaction(m) {
  const el = document.createElement('div')
  el.className = 'float'
  el.style.left = `${10 + Math.random() * 75}%`
  el.innerHTML = `${m.emoji}<small></small>`
  el.querySelector('small').textContent = m.name
  $('stage').append(el)
  setTimeout(() => el.remove(), 2500)
}

// ---------- actions ----------
async function join() {
  $('joinBtn').disabled = true
  try {
    if (!token) {
      const res = await fetch('/dev/login', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }),
      })
      if (!res.ok) throw new Error(`No user "${userId}".`)
      token = (await res.json()).token
      $('me').textContent = userId
    }
    const state = await call('POST', `/parties/${partyId}/join`, { inviteToken: invite ?? undefined })
    stopped = false
    applyParty(state)
    $('hostControls').hidden = !isHost()
    $('joinBtn').hidden = true
    $('banner').dataset.kind = ''
    banner(null)
    connect()
  } catch (err) {
    banner(err.code === 'bad_invite' ? 'This invite link is not valid for this party.' : err.message)
  } finally {
    $('joinBtn').disabled = false
  }
}

async function host(path, body) {
  try {
    const p = await call('POST', `/parties/${partyId}/${path}`, body)
    applyParty(p)
  } catch (err) {
    banner(err.code === 'host_not_connected' ? 'You are not connected; reconnect before controlling playback.' : err.message)
  }
}

$('joinBtn').onclick = join
$('startBtn').onclick = () => host('start')
for (const b of document.querySelectorAll('[data-act]')) b.onclick = () => host('playback', { action: b.dataset.act })
for (const b of document.querySelectorAll('[data-skip]')) {
  b.onclick = () => {
    const to = Math.min(Math.max(0, Math.round(expected() + Number(b.dataset.skip))), party.content.durationMs)
    host('playback', { action: 'seek', positionMs: to })
  }
}
$('seek').onchange = () => host('playback', { action: 'seek', positionMs: Number($('seek').value) })
$('reactions').innerHTML = EMOJIS.map((e) => `<button aria-label="React ${e}">${e}</button>`).join('')
$('reactions').onclick = (e) => {
  const emoji = e.target.closest('button')?.textContent
  if (emoji && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'reaction', emoji }))
}
video.addEventListener('waiting', () => { buffering = true })
for (const ev of ['playing', 'canplay', 'seeked']) video.addEventListener(ev, () => { buffering = false })
video.addEventListener('click', () => drive())

setInterval(() => { drive(); renderStats() }, 1000)
setInterval(() => resync().catch(() => {}), 60000)
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resync().catch(() => {}) })

// Who am I? `?as=` picks a seeded user (dev only); otherwise ask.
if (!userId) {
  const users = await (await fetch('/dev/users')).json()
  $('who').innerHTML = users.map((u) => `<option value="${u.id}">${u.name}</option>`).join('')
  $('who').hidden = false
  $('who').onchange = () => { userId = $('who').value }
  userId = users[0].id
}
$('me').textContent = userId
if (q.get('autojoin')) join()
