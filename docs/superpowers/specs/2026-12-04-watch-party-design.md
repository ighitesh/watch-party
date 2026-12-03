# Watch Party: design

- **Status:** approved by the user, 2026-12-04
- **Date:** 2026-12-04
- **Source of truth:** [`BRIEF.md`](../../../BRIEF.md). This doc refines it; where they differ, the decisions below were agreed after the brief and win.

## 1. Intent

Turn the Watch Party system design (1 Dec design round) into a running, production-style backend that proves the design holds. "Done" means:

1. **Every API works and can be called live:** HTTP endpoints through an API explorer, the reaction (a WebSocket message) through a minimal UI.
2. **The design holds end to end:** playback stays in sync across two server instances, a late joiner lands at the current position, a reconnecting client recovers, and the host dropping pauses everyone until the host resumes.

The backend is the focus. The UI exists only to make sync visible.

## 2. Goals, non-goals, anti-goals

**Goals:** FR-1 to FR-5 and NFR-1 to NFR-5 from the brief, as refined in section 5.

**Non-goals** (anything beyond the brief waits): chat, live streams, real authentication, host transfer, a leave endpoint, scheduled parties, stored reactions, voice/video, a production deployment, a polished UI.

**Anti-goals** (failure even if it "works"):
- State that lives in one instance's memory, so the demo only works when everyone lands on the same instance.
- Guests able to change playback, or the server trusting a user id from a request body.
- A demo that needs hand-holding: it must come up with one `docker compose up` after the one-time movie download.
- A UI that hides drift instead of showing it.

## 3. Constraints

- Runs locally. Docker Compose: Postgres, Redis, a one-shot migration job, and two app instances on separate ports.
- Node 24, TypeScript.
- The schema lives in numbered SQL migration files run by a script (`npm run migrate`), never ad hoc table creation.
- Movies are served by the app with HTTP range requests. A download script fetches them into `media/`, which git ignores (the files are too large for GitHub).
- Built test-first, in priority order, so each completed step works end to end. Small commits, public GitHub repo, process kept in `docs/`.

## 4. Approaches considered

| | Approach | Trade-off | |
|---|---|---|---|
| **A** | TypeScript on Node 24, one app running as two instances; gateway and party service as separate modules inside it | Fastest to test-drive; one language server to UI; looks less "enterprise" than B | **Chosen** |
| B | Java 21 + Spring Boot, same structure | Closer to typical large streaming backends; more code for the same behaviour, slower test loop, UI still separate JS | |
| C | Separate gateway and party-service containers (four app containers) | Mirrors the HLD boxes literally; doubles the moving parts with no requirement asking for it. A's module boundary makes this a mechanical split later | |

Python (only 3.9 installed) and Go (not installed) were dropped.

**Why A:** it gets every flow working end to end soonest, which is the definition of done.

## 5. Decisions

Agreed in the design conversation (3–4 Dec). Each becomes an ADR in `docs/decisions/` (section 13).

| # | Decision |
|---|---|
| D1 | **Stack:** TypeScript, Node 24, Fastify (HTTP, static files with range requests, Swagger UI), `ws` (WebSockets), `pg` (Postgres), `ioredis` (Redis), Vitest. |
| D2 | **Storage split:** Postgres holds users, parties, participants and the playback snapshot (one versioned row per party, overwritten). Redis holds only the per-party pub/sub channels and presence (who is connected, on which instance). |
| D3 | **Accounts:** every account is subscribed, so anyone can host. 10 seeded users. A dev login endpoint issues tokens; real auth is out of scope. |
| D4 | **One live connection per user per party; newest wins.** A second connection replaces the first, which the server closes with reason "replaced". A replaced connection's close never counts as a disconnect. |
| D5 | **No leave endpoint. Disconnecting is leaving.** The participant limit counts users connected right now. |
| D6 | **Participant limit:** default 10, hard cap 50, set at create. The host counts toward it, but **the host's seat is always reserved**: the host's connection is never refused. Enforced atomically in Redis at WebSocket connect. `join` reports "full" early as a hint only. |
| D7 | **Heartbeat:** server pings every 5 s; 15 s without a pong is a disconnect. |
| D8 | **Host drop:** the host's live connection closes or times out (and was not replaced). The server computes the current position, saves the snapshot as PAUSED with version + 1, and broadcasts it. It stays paused until the host presses play. |
| D9 | **Host commands** travel by `POST /parties/{id}/playback`, not over the WebSocket. |
| D10 | **Client sync:** resync every 60 s, on reconnect, and when the tab regains focus. Seek when more than 1 s off the expected position. **Time spent buffering is not drift:** the drift check is skipped while the player is waiting for data. |
| D11 | **Reactions** are not stored; they are only counted for metrics. Lost while a client is away, by design. |
| D12 | **No scheduler.** The lobby covers "create now, start later". |
| D13 | **Metrics:** counters in Redis so both instances add to the same totals, exposed at `GET /metrics`. Built last. |
| D14 | **Catalog:** two open movies, served locally from `media/` with range requests and fetched by `scripts/download-movies.sh`: *Big Buck Bunny* (`https://archive.org/download/BigBuckBunny_124/Content/big_buck_bunny_720p_surround.mp4`, 62 MB, CC BY 3.0, Blender Foundation) and *Elephants Dream* (`https://archive.org/download/ElephantsDream/ed_hd.mp4`, 68 MB, CC BY 2.5, Orange Open Movie Project / Blender Foundation). Each duration is measured once from the file and written into the catalog. The README credits both. |
| D15 | **Walkthrough:** demonstrates "party full" with a party created with limit 3 (the default stays 10). It keeps the host page open and drives play, pause and seek from `/docs`, so each API call visibly moves both players. |
| D16 | **Instance crash is in scope; the surviving instance takes over.** Each instance renews a 15 s lease in Redis every 5 s. Every instance sweeps for expired leases: it frees the dead instance's seats and, if the host was on it, pauses the party. A restarted instance clears its own leftovers before accepting connections. |
| D17 | **Playing implies the host is present.** `start` and every `playback` action return 409 `host_not_connected` unless the host has a live connection. The check runs inside the playback row lock (section 11). |
| D18 | **Reactions are rate-limited per connection** to about 5 per second (token bucket: 5 tokens, refilled at 5/s). A reaction over the limit gets `{type:'error', code:'rate_limited'}`; it is not broadcast, and the socket stays open. |
| D19 | **Requirements doc:** `docs/requirements.md` lists each requirement with how we'll know it's done, links it to the tests that prove it, and is marked pass/fail at the end of the build. |

**Builder's calls made in this doc** (flagged so they can be challenged):

- C1. **Start begins playback:** `start` sets the snapshot to PLAYING at 0.
- C2. **The server computes the position for play and pause** from the saved snapshot; only `seek` takes a position. The host's player follows the returned snapshot like everyone else's, so the host and guests can't disagree about where pause happened.
- C3. **Times are integers in milliseconds**, stamped by the app's clock (`Date.now()`). Both instances share one machine's clock in this setup.
- C4. **The WebSocket token goes in the query string,** because browsers can't set headers on a WebSocket.
- C5. **The WebSocket `hello` message carries the current snapshot,** so there is no gap between "fetch snapshot" and "subscribe" where an event could be missed. The client keeps whichever snapshot has the higher version.
- C6. **Reactions are a fixed set of emoji** (e.g. 👍 😂 😮 😢 ❤️ 🔥), allowed whenever the sender is connected (lobby or live).
- C7. **A `presence` event** (who is connected) is broadcast on every connect and disconnect, so the UI can show who is in the party and whether the host is there.
- C8. **The host is a participant too.** `create` inserts the host's participant row; the host's `join` needs no invite token.
- C9. **Host closing the tab (or refreshing) pauses immediately.** A clean close is a leave, and the brief says the video pauses when the host leaves. No grace period.
- C10. **No gap on connect:** the gateway subscribes to the party channel before reading the snapshot for `hello`. An event that lands in between arrives twice at most, and the client drops the older version.
- C11. **End of movie:** the position is clamped to the duration, and the status stays as it is. The host can seek back or pause.
- C12. **`joins` counts every successful join call,** so refreshes count too. It measures how often the link is opened, not unique people.
- C13. **Repo:** public GitHub repo `watch-party` under the logged-in `gh` account. **Nothing is pushed without the user's approval**; commits stay local until then.
- C14. **D4 overrides the brief's multi-device note.** The brief says every connection a user has receives every broadcast. With one connection per user per party, a second device replaces the first.

## 6. Architecture

```
            browser (host)                 browser (guest)
              │  HTTP + WS                    │  HTTP + WS
      ┌───────▼────────┐              ┌───────▼────────┐
      │ app instance 1 │              │ app instance 2 │   same image, ports 3001 / 3002
      │ ┌────────────┐ │              │ ┌────────────┐ │
      │ │ http (API) │ │              │ │ http (API) │ │
      │ │ gateway(WS)│ │              │ │ gateway(WS)│ │
      │ │ party svc  │ │              │ │ party svc  │ │
      │ └────────────┘ │              │ └────────────┘ │
      └──┬─────────┬───┘              └──┬─────────┬───┘
         │         └──────── Redis ──────┘         │      pub/sub channel per party + presence
         └─────────────── Postgres ────────────────┘      users, parties, participants, playback
```

**Modules** (inside `src/`):

- `http/`: Fastify routes, auth hook (token → user), request validation, Swagger. Routes call the party service; they never touch Redis or SQL directly.
- `party/`: the party service, the only writer of parties, participants and playback. Validates, stamps, saves, then publishes on the party's channel. Also handles `host-disconnected`.
- `gateway/`: WebSocket server. Authenticates the socket, claims presence, keeps the socket ↔ party/user/role map **in memory**, runs heartbeats, subscribes to the channels of parties it has sockets for, and pushes channel messages to local sockets. It publishes reactions and `host-disconnected`; it never writes Postgres.
- `presence/`: Redis presence (atomic Lua scripts for claim and release).
- `bus/`: thin pub/sub wrapper (one subscriber connection per instance).
- `db/`: pool, migrations runner, queries.
- `public/`: the minimal UI (plain HTML + JS, no build step).

**Config** (env): `PORT`, `INSTANCE_ID`, `DATABASE_URL`, `REDIS_URL`, `TOKEN_SECRET`, `HEARTBEAT_INTERVAL_MS` (5000), `HEARTBEAT_TIMEOUT_MS` (15000), `MEDIA_DIR`. Tests shorten the heartbeat timers.

**Compose services:** `postgres`, `redis`, `migrate` (runs `npm run migrate` then exits), `app1` (port 3001, `INSTANCE_ID=app1`), `app2` (port 3002, `INSTANCE_ID=app2`). Apps start after `migrate` completes. `./media` is mounted read-only.

## 7. Data model

`migrations/001_init.sql` (the runner records applied files in `schema_migrations` and applies new ones in order, each in a transaction):

```sql
CREATE TABLE users (
  id          TEXT PRIMARY KEY,            -- 'u1'..'u10'
  name        TEXT NOT NULL,
  subscribed  BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE parties (
  id               TEXT PRIMARY KEY,       -- short random id
  host_id          TEXT NOT NULL REFERENCES users(id),
  content_id       TEXT NOT NULL,          -- catalog id
  status           TEXT NOT NULL CHECK (status IN ('LOBBY','LIVE')),
  max_participants INT  NOT NULL CHECK (max_participants BETWEEN 2 AND 50),
  invite_token     TEXT NOT NULL UNIQUE,   -- random, unguessable
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at       TIMESTAMPTZ
);

CREATE TABLE participants (
  party_id   TEXT NOT NULL REFERENCES parties(id),
  user_id    TEXT NOT NULL REFERENCES users(id),
  role       TEXT NOT NULL CHECK (role IN ('HOST','GUEST')),
  joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (party_id, user_id)
);

CREATE TABLE playback (
  party_id     TEXT PRIMARY KEY REFERENCES parties(id),
  status       TEXT NOT NULL CHECK (status IN ('PLAYING','PAUSED')),
  position_ms  BIGINT NOT NULL,
  updated_at   BIGINT NOT NULL,            -- epoch ms when position_ms was true
  version      BIGINT NOT NULL
);
```

`002_seed_users.sql` inserts the 10 users (subscribed = true). The participant row records membership (who has ever joined); whether someone is connected comes from Redis presence, not Postgres.

A playback row is created at `create` (PAUSED, 0 ms, version 0). Every write locks the row (`SELECT … FOR UPDATE` in a transaction), computes the new state and writes `version = version + 1`.

**Current position** (shared helper used by server and client):
`PLAYING ? min(position_ms + (now − updated_at), duration_ms) : position_ms`.

## 8. Redis

| Key / channel | Type | Purpose |
|---|---|---|
| `party:{id}:presence` | hash `userId → JSON {connId, instanceId, role}` | Who is connected now. Seat count = number of fields. |
| `party:{id}` | pub/sub channel | All party events, published by any instance. |
| `metrics` | hash of counters | `HINCRBY` per event. |
| `instance:{id}:alive` | string, 15 s TTL | Lease, renewed every 5 s by the live instance. |
| `instances` | set | Instance ids that have ever registered (the sweep's work list). |
| `instance:{id}:conns` | set of `partyId\|userId\|connId` | Index of the instance's presence entries, so a sweep can find them. Kept in step by Claim and Release. |

**Claim (Lua, atomic)** on WebSocket connect, given `userId`, `connId`, `role`, `max`:
1. If the user already has a field: overwrite it, return `replaced` with the old `connId`.
2. Else if role is HOST: set it, return `ok`.
3. Else count guests (fields minus the host's field, if present). If `guests >= max − 1` return `full`. Else set it, return `ok`.

The `max − 1` keeps the host's seat free whether or not the host is connected.

**Release (Lua, compare-and-delete)** on socket close, given `userId`, `connId`: delete the field only if it still holds this `connId`; return whether it deleted. A replaced connection's release returns false, so it causes no presence change and no host-drop.

**Sweep** (every instance, every 5 s): for each id in `instances` whose lease has expired, run Release on every entry in `instance:{id}:conns`. For each entry actually deleted, publish `presence`, and if its role was HOST, the sweeping instance runs the host-disconnected handling itself. Then drop the id from `instances`. Release is compare-and-delete and the pause is idempotent, so two instances sweeping at once is harmless. On startup, an instance runs the same cleanup for its own id before it starts accepting connections, because a quick restart can come back before its old lease expires.

**On `replaced`:** the gateway publishes `{kind:'kick', connId}` on the party channel; whichever instance holds that socket closes it with code 4001.

## 9. HTTP API

All endpoints except dev login, catalog and media need `Authorization: Bearer <token>`. The caller's identity always comes from the token. Errors use `{ "error": { "code": "...", "message": "..." } }`.

**PartyState** (returned by create, join, start, get; also inside WS events):

```json
{
  "id": "k3x9p2",
  "hostId": "u1",
  "content": { "id": "bbb", "title": "Big Buck Bunny", "durationMs": 596000, "url": "/media/bbb.mp4" }   // durationMs measured from the file,
  "status": "LIVE",
  "maxParticipants": 10,
  "inviteUrl": "http://localhost:3001/p/k3x9p2?invite=Zq…",   // only included for the host
  "participants": [ { "userId": "u1", "name": "Asha", "role": "HOST", "connected": true } ],
  "playback": { "status": "PLAYING", "positionMs": 120500, "updatedAt": 1764826800000, "version": 7 },
  "serverTime": 1764826803120
}
```

`serverTime` lets the client compute elapsed time and the expected position.

| Endpoint | Body | Success | Errors |
|---|---|---|---|
| `POST /dev/login` | `{ "userId": "u3" }` | `200 { token, user }` | 404 unknown user |
| `GET /dev/users` | – | `200 [user]` | – |
| `GET /catalog` | – | `200 [content]` | – |
| `GET /media/{file}` | – | `200` / `206` with range | 404, 416 |
| `POST /parties` | `{ "contentId": "bbb", "maxParticipants"?: 10 }` | `201 PartyState` (with `inviteUrl`) | 400 bad content or limit outside 2–50, 403 not subscribed |
| `POST /parties/{id}/join` | `{ "inviteToken": "…" }` (omit for the host) | `200 PartyState + { "full": bool }` (idempotent: registers the participant if new, always returns current state) | 403 bad invite, 404 no party |
| `POST /parties/{id}/start` | – | `200 PartyState` | 403 not host, 409 already live, 409 `host_not_connected` |
| `POST /parties/{id}/playback` | `{ "action": "play" \| "pause" \| "seek", "positionMs"?: n }` (`positionMs` required for seek, 0 ≤ n ≤ duration) | `200 PartyState` | 400 invalid, 403 not host, 409 party in lobby, 409 `host_not_connected` |
| `GET /parties/{id}` | – | `200 PartyState` | 403 not a participant, 404 |
| `GET /metrics` | – | `200 { partiesCreated, partiesStarted, joins, reactions, playbackCommands, hostDisconnects, activeConnections }` | – |
| `GET /health` | – | `200 { instanceId }` | – |

`activeConnections` is summed live from presence hashes, not a counter. `GET /docs` serves Swagger UI with a bearer-token field, generated from the route schemas.

**Playback semantics:** `start` and `playback` need the host to have a live connection (D17); from `/docs` this means the host's page is open in another tab. `play` on PLAYING and `pause` on PAUSED still succeed and return the state, without bumping the version or broadcasting. `seek` keeps the current play/pause status.

## 10. WebSocket protocol

**Connect:** `GET /ws?partyId={id}&token={token}` (upgrade). The gateway checks the token, that the party exists, and that the user has a participant row (that is, has called `join`), then runs Claim.

**Close codes:**

| Code | Meaning | Client should |
|---|---|---|
| 4001 | replaced by a newer connection of the same user | not reconnect; show "opened elsewhere" |
| 4003 | party full | not auto-reconnect; show "party full" with a retry button |
| 4004 | not a participant / bad token / no party | not reconnect; send the user back through join |
| other (1006, 1001, …) | dropped | reconnect with backoff 1, 2, 4, 8, 10 s (capped) |

**Server → client** (JSON, every message has `type`):

```jsonc
{ "type": "hello",    "connId": "…", "instanceId": "app2", "party": PartyState }
{ "type": "started",  "party": PartyState }
{ "type": "playback", "playback": { ...snapshot }, "reason": "host" | "host_disconnected", "serverTime": n }
{ "type": "reaction", "emoji": "🔥", "userId": "u4", "name": "Ravi", "serverTime": n }
{ "type": "presence", "participants": [ { "userId", "name", "role", "connected" } ] }
{ "type": "error",    "code": "bad_reaction" | "rate_limited", "message": "…" }   // socket stays open
```

**Client → server:**

```jsonc
{ "type": "reaction", "emoji": "🔥" }
```

**Heartbeat:** the server sends protocol-level ping frames every `HEARTBEAT_INTERVAL_MS`. Browsers answer them automatically. A socket with no pong for `HEARTBEAT_TIMEOUT_MS` is terminated and handled exactly like a close.

**Channel messages** (instance ↔ instance on `party:{id}`): `{kind:'event', event}` (forward `event` to every local socket of that party), `{kind:'kick', connId}`, `{kind:'host-disconnected', connId}`. Each instance subscribes to a party channel when its first local socket for that party connects and unsubscribes when its last one closes.

## 11. Flows

**Create → join → start → playback**
1. Host: `POST /parties` → party in LOBBY, playback PAUSED@0 v0, host participant row, `inviteUrl`.
2. Host opens the party page → `POST /join` (no token needed) → WS connect → `hello`.
3. Guest opens the invite link → `POST /join {inviteToken}` → participant row → WS connect (maybe on the other instance) → `hello` with LOBBY state. Everyone gets `presence`.
4. Host: `POST /start` → LIVE, playback PLAYING@0 v1 → `started` published → both instances push it.
5. Host: `POST /playback {pause}` → service locks the row, computes the position, saves PAUSED vN+1, publishes `playback` → every socket on every instance gets it → players pause and seek if more than 1 s off.

**Late join:** same as step 3 while LIVE. `join` returns PLAYING with `positionMs`, `updatedAt`, `serverTime`; the client computes the expected position and starts there. Earlier reactions are not replayed.

**Reconnect:** the socket drops → client backs off and reconnects → `GET /parties/{id}` → WS connect → `hello` snapshot. If the old socket is still half-open on the server, Claim replaces it (the old one is kicked with 4001, its release is a no-op). The client applies whichever snapshot has the higher version.

**Host drop → resume**
1. The host's socket closes, or misses pongs for 15 s and is terminated.
2. The gateway runs Release. If it deleted the field and the role is HOST, it publishes `host-disconnected` and `presence`. If Release returned false (replaced), nothing happens.
3. The party service (on the instance that detected it) handles `host-disconnected`: lock the row; if it is already PAUSED, do nothing. Otherwise save PAUSED at the computed position with version + 1, publish `playback` with `reason: host_disconnected`, and count `hostDisconnects`.
4. Guests see "host disconnected, paused". When the host comes back (join → WS → `hello`), the state is still PAUSED. The host presses play → normal `POST /playback`.

**Party full (limit 3):** host + 2 guests connected. A third guest's `join` returns `full: true` (the UI says "party full"). If they connect anyway, Claim returns `full` and the socket closes with 4003. When a guest disconnects, the seat frees.

**Host-presence check vs. host drop (D17):** `start` and `playback` lock the playback row first, then check presence, then write. The host-drop handler runs after Release and takes the same lock. Either the command sees the host gone and returns 409, or it finishes first and the drop handler then pauses. The party can't end up PLAYING without a host.

**Instance crash:** host on app1, guests on app2. app1 dies without cleaning up. Within about 20 s (lease expiry plus one sweep), app2 sees the lease gone, releases app1's entries, publishes `presence`, and pauses the party with `reason: host_disconnected`. The guests on app2 stay connected and see the pause. The host reconnects through app2, or through app1 once it's back, and presses play.

**Guest drop:** Release, `presence` broadcast. Nobody else's playback is affected (NFR-5).

## 12. Client (minimal UI)

**Pages** (served from `public/` by every instance):
- `/`: pick a seeded user (dev login), pick a movie and a limit, create a party, copy the invite link.
- `/p/{partyId}?invite=…&as={userId}`: the participant page. `as` logs that user in, so several participants can sit in one browser. The page lists the instance it is served from, which is the instance its socket uses.
- `/demo?party={id}&invite=…`: a grid of iframes, for example host on app1 and two guests on app2, so sync can be seen on one screen.

**Participant page shows:** the video; the instance it's connected to; connection state; the snapshot version; expected position vs. the player's position and the drift between them; host present or absent; who is connected; reaction buttons and reactions floating over the video. Guests get no player controls. The host gets play, pause, ±10 s, and a seek bar, each of which calls `POST /playback`. The host's player then follows the returned snapshot like everyone else's.

**Sync loop:**
- Keep the highest-version snapshot. Estimate `offset = serverTime − Date.now()` from each message.
- `expected = PLAYING ? positionMs + (Date.now() + offset − updatedAt) : positionMs`, clamped to the duration.
- On a new snapshot: apply play/pause, then run the drift check.
- Every 1 s: if the player is waiting for data (a `waiting` event without a later `playing`/`canplay`, or `readyState < HAVE_FUTURE_DATA`), skip. Otherwise, if `|currentTime − expected| > 1 s`, seek to `expected`.
- Resync with `GET /parties/{id}` every 60 s, on reconnect, and on `visibilitychange` to visible.
- Autoplay: the page needs one click ("Join party") before playback starts, to satisfy the browser's autoplay rules.

## 13. Repo layout and process

```
BRIEF.md
README.md                     setup, run, walkthrough, licences
docker-compose.yml  Dockerfile  package.json  tsconfig.json
migrations/001_init.sql  002_seed_users.sql
scripts/migrate.ts  scripts/download-movies.sh
src/{http,party,gateway,presence,bus,db}/  src/catalog.ts  src/server.ts
public/                       minimal UI
test/                         unit, integration, e2e
media/                        git-ignored movie files
docs/
  superpowers/specs/          this design
  superpowers/plans/          implementation plan
  decisions/NNNN-*.md         ADRs, one per decision in section 5
  requirements.md             each requirement, how we'll know it's done, its tests, pass/fail
  reviews/                    code review findings and how each was resolved
  walkthrough.md              scripted demo of every API and every scenario
```

Public GitHub repo. Small commits, one behaviour per commit, test first.

## 14. Testing

- **Unit:** the position helper, command validation, claim/release outcomes.
- **Integration:** Postgres and Redis from compose (a separate test database). HTTP through `fastify.inject`. Presence Lua scripts against real Redis.
- **End to end:** start **two app instances in-process** on random ports sharing Postgres and Redis, with real `ws` clients. One test per scenario: cross-instance playback, late join position, reconnect with snapshot, replaced connection (4001, no host-drop), party full (4003) with host seat reserved, reaction reaches everyone including the sender across instances, reactions over ~5/s get `rate_limited` and the socket stays open, host clean close pauses, host half-open (client stops answering pings) pauses after the timeout, host resume, guest drop leaves others untouched, `start`/`playback` refused while the host is not connected, **instance crash** (stop the host's instance without cleanup, as a crash would: no Release, no lease renewal; the party pauses and the guests on the other instance stay connected and get the pause), and restart cleanup.
- Heartbeat timers are shortened in tests through config.
- The UI is checked by hand with `docs/walkthrough.md`.

## 15. Build order

Each step ends working end to end, with tests and a commit.

1. **Skeleton:** repo, compose (Postgres, Redis), migrations runner and 001/002, Fastify app, `/health`, dev login, catalog, Swagger.
2. **Party HTTP API:** create, join, get, start. Callable live from `/docs`.
3. **Playback HTTP:** `POST /playback` with versioned snapshot and the position helper.
4. **Gateway and fan-out:** WS connect, presence claim and release (newest wins, limit, host seat), per-party pub/sub, `hello` / `presence` / `started` / `playback` events across two instances. Compose runs app1 and app2.
5. **Reactions** over WS, with the per-connection rate limit.
6. **Host drop:** close and heartbeat → pause; resume; host-presence check on `start`/`playback`; instance lease and sweep.
7. **Media:** download script, range-served `/media`.
8. **UI:** home page, participant page with the sync loop and reconnect, demo grid.
9. **Metrics.**
10. **Walkthrough, README, and the final pass/fail marking in `docs/requirements.md`.**

Then code review, with findings and fixes recorded in `docs/reviews/`.

## 16. Left to the builder

Exact file and function names, token format (HMAC-signed user id), short-id format, the Swagger schema details, the UI's styling, and the backoff jitter.

## 17. Questions from the builder check (resolved 4 Dec)

- **Instance crash:** in scope; the surviving instance takes over (D16), with an end-to-end test.
- **Host controls without a connection:** refused (D17). The walkthrough keeps the host page open and drives play, pause and seek from `/docs`, so the API call visibly moves both players.
- **Repo:** public, pushed only with the user's approval (C13).
