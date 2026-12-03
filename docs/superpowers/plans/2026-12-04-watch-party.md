# Watch Party Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local, two-instance Watch Party backend (create, join, start, host-only synced playback, emoji reactions) that proves sync, late join, reconnect, host drop and instance crash, with a minimal UI that makes sync visible.

**Architecture:** One Node/TypeScript app, run twice by Docker Compose (app1 :3001, app2 :3002). Each instance runs an HTTP API (Fastify), a WebSocket gateway (`ws`) and the party service as separate modules. Postgres holds parties, participants and the versioned playback snapshot; Redis carries per-party pub/sub and presence (atomic Lua claim/release, instance leases).

**Tech Stack:** Node 24 (runs `.ts` directly via type stripping, no build step), TypeScript (typecheck only), Fastify 5 + @fastify/static + @fastify/swagger + @fastify/swagger-ui, ws 8.18+, pg, ioredis, Vitest. Postgres 17, Redis 7.4. Plain HTML/JS UI.

**Spec:** `docs/superpowers/specs/2026-12-04-watch-party-design.md` (decisions D1–D19, calls C1–C14). Requirements and their tests: `docs/requirements.md`.

## Global Constraints

- TypeScript must be erasable-only (no enums, namespaces or constructor parameter properties); imports use explicit `.ts` / `.js` extensions. `tsconfig.json`: `"noEmit": true, "allowImportingTsExtensions": true, "erasableSyntaxOnly": true, "verbatimModuleSyntax": true, "strict": true, "allowJs": true, "module": "nodenext"`.
- Identity always comes from the bearer token (HTTP) or the `token` query param (WS), never from a request body.
- All times are integer milliseconds from `now()` (default `Date.now`) (C3).
- Schema changes only through numbered files in `migrations/`, applied by `scripts/migrate.ts` (`npm run migrate`).
- `media/` is git-ignored; movies come only from `scripts/download-movies.sh`.
- Error body: `{ "error": { "code": string, "message": string } }`.
- Defaults: participant limit 10, cap 50, min 2; heartbeat ping 5000 ms, timeout 15000 ms; lease TTL 15000 ms renewed every 5000 ms, sweep every 5000 ms; reactions 5 tokens refilled at 5/s; client drift tolerance 1000 ms, resync 60000 ms.
- Allowed reactions (C6): `👍 😂 😮 😢 ❤️ 🔥`.
- Close codes: 4001 replaced, 4003 full, 4004 not a participant / bad token / no party.
- Every task that adds tests replaces the planned test names in the matching row of `docs/requirements.md` with links to the real tests (`test/file.test.ts` › test name). Statuses stay `not run` until Task 13.
- **Two commits per task** (user, 4 Dec): first `test: …` with only the new failing tests (the run showing them fail is part of the step), then `feat: …` with the code that makes them pass. Tasks with no automated tests (11, 13) commit their work directly. Small commits, one behaviour each, message ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. **Never push without the user's approval** (C13).
- Tests need `docker compose up -d postgres redis` (host ports 54329 and 63799). Tests use database `watchparty_test` and Redis DB 1; files run serially (`fileParallelism: false`).

## Review Focus

1. **Malformed WebSocket input** (not JSON, unknown `type`, frames over 4 KB) → an `error` event (`bad_message`), socket stays open; an oversized frame closes with 1009 (ws `maxPayload: 4096`). Test in Task 7.
2. **Bad playback bodies** (`seek` with missing, negative, fractional or non-numeric `positionMs`; unknown `action`) → 400, no version bump. Test in Task 6.
3. **Concurrent host commands** (several `POST /playback` at once) → versions strictly increase by 1 each, none lost. Test in Task 6.
4. **WebSocket connect to a missing party or with a forged token** → closes with 4004, nothing written to presence. Test in Task 5.
5. **Forged or malformed bearer token** → 401, never treated as another user. Test in Task 2.

---

## File map

```
package.json  tsconfig.json  vitest.config.ts  Dockerfile  docker-compose.yml  .dockerignore
docker/initdb/01-test-db.sql          creates watchparty_test
migrations/001_init.sql  002_seed_users.sql
scripts/migrate.ts                    CLI: applies migrations to DATABASE_URL
scripts/download-movies.sh            fetches the two movies into media/
src/config.ts                         Config type + loadConfig(env)
src/types.ts                          shared domain types (PartyState, events, …)
src/errors.ts                         AppError
src/auth.ts                           signToken / verifyToken (HMAC)
src/catalog.ts                        the two movies
src/db/pool.ts  src/db/migrate.ts
src/redis.ts                          createRedis(url)
src/bus.ts                            per-party pub/sub over Redis
src/metrics.ts                        Redis counters
src/presence/presence.ts              claim / release / connectedUsers / isConnected / releaseInstance (Lua)
src/presence/lease.ts                 renewLease / findDeadInstances / forgetInstance
src/party/repo.ts                     SQL for parties, participants, playback
src/party/service.ts                  the party service (only writer of Postgres state)
src/gateway/gateway.ts                WebSocket server, heartbeats, kicks, fan-out to local sockets
src/gateway/rateLimit.ts              token bucket
src/http/app.ts                       Fastify app: auth hook, error handler, swagger, static, routes
src/http/routes.ts                    route handlers + JSON schemas
src/server.ts                         startInstance(config) wiring
src/main.ts                           entry point: startInstance(loadConfig(process.env))
public/sync.js                        position + drift math (used by server and browser)
public/index.html  public/party.html  public/party.js  public/demo.html  public/style.css
test/helpers.ts  test/globalSetup.ts  test/*.test.ts
docs/decisions/0001-…0019-*.md        ADRs
docs/walkthrough.md  README.md
```

---

### Task 1: Skeleton: compose, migrations, config, health, ADRs

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `docker/initdb/01-test-db.sql`, `migrations/001_init.sql`, `migrations/002_seed_users.sql`, `scripts/migrate.ts`, `src/config.ts`, `src/db/pool.ts`, `src/db/migrate.ts`, `src/http/app.ts`, `src/server.ts`, `src/main.ts`, `test/globalSetup.ts`, `test/helpers.ts`, `docs/decisions/0001-…` to `0019-…`
- Test: `test/migrate.test.ts`, `test/health.test.ts`

**Interfaces:**
- Produces:
  - `type Config = { port: number; instanceId: string; databaseUrl: string; redisUrl: string; tokenSecret: string; publicBaseUrl: string; mediaDir: string; heartbeatIntervalMs: number; heartbeatTimeoutMs: number; leaseIntervalMs: number; leaseTtlMs: number; sweepIntervalMs: number; reactionBurst: number; reactionPerSec: number }`
  - `loadConfig(env: NodeJS.ProcessEnv): Config`. Env names: `PORT, INSTANCE_ID, DATABASE_URL, REDIS_URL, TOKEN_SECRET, PUBLIC_BASE_URL` (default `http://localhost:${PORT}`), `MEDIA_DIR` (default `./media`), `HEARTBEAT_INTERVAL_MS, HEARTBEAT_TIMEOUT_MS, LEASE_INTERVAL_MS, LEASE_TTL_MS, SWEEP_INTERVAL_MS`. Defaults per Global Constraints.
  - `createPool(url: string): pg.Pool`
  - `migrate(pool: pg.Pool, dir: string): Promise<string[]>`: applies new `NNN_*.sql` files in name order, each in a transaction, recording them in `schema_migrations(name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ)`. Returns the names it applied.
  - `buildApp(deps: AppDeps): Promise<FastifyInstance>` (grows in later tasks); `GET /health` → `{ instanceId }`; Swagger UI at `/docs`.
  - `type Instance = { port: number; url: string; config: Config; close(): Promise<void>; crash(): Promise<void> }`
  - `startInstance(config: Config): Promise<Instance>` (listens on `config.port`; port 0 picks a free port). `crash()` equals `close()` until Task 9.
  - `test/helpers.ts`: `testConfig(overrides?: Partial<Config>): Config` (port 0, unique `instanceId`, test DB/Redis URLs, secret `test-secret`), `startTestInstance(overrides?)`, `resetState(): Promise<void>` (truncate `parties, participants, playback` CASCADE; `FLUSHDB` on Redis DB 1).

- [ ] **Step 1: Project files.** `package.json` (`"type": "module"`, `"engines": {"node": ">=24"}`, scripts `start: node src/main.ts`, `migrate: node scripts/migrate.ts`, `test: vitest run`, `typecheck: tsc --noEmit`, `movies: bash scripts/download-movies.sh`), dependencies per Tech Stack, `tsconfig.json` per Global Constraints, `vitest.config.ts` (`globalSetup: test/globalSetup.ts`, `fileParallelism: false`, env `DATABASE_URL=postgres://watch:watch@localhost:54329/watchparty_test`, `REDIS_URL=redis://localhost:63799/1`).
- [ ] **Step 2: Compose.** Services: `postgres` (postgres:17, user/password/db `watch`/`watch`/`watchparty`, port `54329:5432`, mounts `docker/initdb`, healthcheck `pg_isready`); `redis` (redis:7.4, `63799:6379`, healthcheck `redis-cli ping`); `migrate` (build `.`, `command: node scripts/migrate.ts`, depends on postgres healthy); `app1`, `app2` (build `.`, `PORT=3001`/`3002`, `INSTANCE_ID=app1`/`app2`, `PUBLIC_BASE_URL=http://localhost:3001`/`3002`, `TOKEN_SECRET=dev-secret`, `./media:/app/media:ro`, depend on `migrate` completed_successfully and redis healthy). `Dockerfile`: `node:24-slim`, `npm ci --omit=dev`, copy `src migrations scripts public`, `CMD ["node","src/main.ts"]`.
- [ ] **Step 3: Migrations.** `001_init.sql` exactly as spec §7. `002_seed_users.sql`: users `u1`…`u10` named Asha, Ravi, Meera, Kabir, Priya, Arjun, Zoya, Vikram, Neha, Dev, all `subscribed = true`.
- [ ] **Step 4: Write the failing tests**

```ts
// test/migrate.test.ts
test('applies migrations once, in order', async () => {
  const pool = createPool(process.env.DATABASE_URL!)
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
  expect(await migrate(pool, 'migrations')).toEqual(['001_init.sql', '002_seed_users.sql'])
  expect(await migrate(pool, 'migrations')).toEqual([])
  expect((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(10)
})
// test/health.test.ts
test('health reports the instance id', async () => {
  const inst = await startTestInstance({ instanceId: 'h1' })
  const res = await fetch(`${inst.url}/health`)
  expect(await res.json()).toEqual({ instanceId: 'h1' })
  await inst.close()
})
```

- [ ] **Step 5: Run** `docker compose up -d postgres redis && npm test` → FAIL (modules missing).
- [ ] **Step 6: Implement** `config.ts`, `db/pool.ts`, `db/migrate.ts`, `scripts/migrate.ts` (reads `DATABASE_URL`, logs applied names), `http/app.ts`, `server.ts`, `main.ts`, `test/globalSetup.ts` (runs `migrate` on the test DB), `test/helpers.ts`.
- [ ] **Step 7: Run** `npm test && npm run typecheck` → PASS. Then `docker compose up --build -d && curl localhost:3001/health && curl localhost:3002/health` → `{"instanceId":"app1"}` and `{"instanceId":"app2"}`.
- [ ] **Step 8: ADRs.** One file per decision D1–D19 in `docs/decisions/NNNN-<slug>.md` (Status: accepted 2026-12-04; Context; Decision; Consequences — a few lines each, taken from spec §5 and §17).
- [ ] **Step 9: Commit** (`chore: project skeleton, compose, migrations, health`; then `docs: ADRs for D1–D19`).

---

### Task 2: Dev login, auth, catalog

**Files:**
- Create: `src/auth.ts`, `src/errors.ts`, `src/catalog.ts`, `src/http/routes.ts`
- Modify: `src/http/app.ts` (auth hook, error handler, register routes)
- Test: `test/auth.test.ts`

**Interfaces:**
- Produces:
  - `signToken(userId: string, secret: string): string` → `${userId}.${base64url(hmacSha256(userId))}`; `verifyToken(token: string, secret: string): string | null` (constant-time compare).
  - `class AppError extends Error { status: number; code: string }` with constructor `(status, code, message)`.
  - `type Content = { id: string; title: string; durationMs: number; url: string }`; `CATALOG: Content[]` = `bbb` "Big Buck Bunny" 596480 `/media/bbb.mp4`, `ed` "Elephants Dream" 653824 `/media/ed.mp4`; `findContent(id: string): Content | undefined`.
  - Fastify decorator `request.userId: string` set by `app.authenticate` preHandler; routes opt in with `{ preHandler: app.authenticate }`. Missing/invalid token → 401 `unauthorized`. Schema-validation failures → 400 `bad_request`.
  - Routes: `POST /dev/login {userId}` → `{ token, user: {id,name,subscribed} }` (404 `unknown_user`), `GET /dev/users`, `GET /catalog`.

- [ ] **Step 1: Write the failing tests**

```ts
test('dev login returns a token that verifies to the user', …)          // POST /dev/login {userId:'u3'} → 200; verifyToken(token)==='u3'
test('dev login rejects unknown user', …)                                // 404, error.code 'unknown_user'
test('forged or malformed tokens are rejected', …)                       // verifyToken('u1.bad')===null; verifyToken('nodot')===null;
                                                                         // signToken('u1','other-secret') fails verifyToken with test secret
test('lists seeded users and the catalog', …)                            // 10 users; catalog ids ['bbb','ed'] with durations 596480, 653824
```

- [ ] **Step 2: Run** `npx vitest run test/auth.test.ts` → FAIL.
- [ ] **Step 3: Implement** the files above. Swagger: declare `bearerAuth` security scheme; every route has a JSON schema with `tags` so `/docs` groups them.
- [ ] **Step 4: Run** → PASS; `npm run typecheck` clean.
- [ ] **Step 5: Commit** `feat: dev login, token auth, catalog`.

---

### Task 3: Create, join, get party

**Files:**
- Create: `src/types.ts`, `src/party/repo.ts`, `src/party/service.ts`, `src/redis.ts`
- Modify: `src/http/routes.ts`, `src/server.ts` (create pool, redis, service; pass to `buildApp`)
- Test: `test/party-http.test.ts`

**Interfaces:**
- Consumes: Task 2 auth, catalog, `AppError`.
- Produces:
  - `src/types.ts`: `Role = 'HOST'|'GUEST'`; `Playback = { status: 'PLAYING'|'PAUSED'; positionMs: number; updatedAt: number; version: number }`; `ParticipantView = { userId: string; name: string; role: Role; connected: boolean }`; `PartyState` exactly as spec §9 (`inviteUrl` only when the caller is the host); `ServerEvent` union and `ChannelMessage = { kind: 'event'; event: ServerEvent } | { kind: 'kick'; connId: string }` per spec §10.
  - `createRedis(url: string): Redis`
  - `createPartyService(deps: { pool: Pool; redis: Redis; config: Config; now?: () => number }): PartyService` with, in this task: `create(userId, { contentId, maxParticipants? }): Promise<PartyState>`, `join(userId, partyId, inviteToken?): Promise<PartyState & { full: boolean }>`, `get(userId, partyId): Promise<PartyState>`, `membership(partyId, userId): Promise<{ role: Role; hostId: string; maxParticipants: number } | null>`, `participantsView(partyId): Promise<ParticipantView[]>`. `connected` reads the presence hash `party:{id}:presence` directly with `HKEYS` until Task 4 replaces it with `connectedUsers`.
  - Ids: party id = 8 chars `[a-z0-9]` from `crypto.randomBytes`; invite token = 24 random bytes base64url.
  - `create` inserts party (LOBBY), host participant row (C8), playback row (PAUSED, 0, `now()`, 0) in one transaction.
  - `join`: 404 `not_found`; host needs no invite; others need matching `inviteToken` else 403 `bad_invite`; `INSERT … ON CONFLICT DO NOTHING` as GUEST. `full` = caller not currently connected AND caller is not host AND connected guests ≥ max − 1.
  - `get`: 404 `not_found`; 403 `not_participant` if no participant row.
  - Routes: `POST /parties` (201), `POST /parties/:id/join`, `GET /parties/:id`, all authenticated. Body schema: `maxParticipants` integer 2–50 (else 400 `bad_request`); unknown `contentId` → 400 `bad_content`.

- [ ] **Step 1: Write the failing tests** (`test/party-http.test.ts`; helper `api(inst, token)` returns `{ post(path, body?), get(path) }` → `{ status, body }`)

```ts
test('create returns lobby party with invite link', …)   // 201; status 'LOBBY'; playback {status:'PAUSED',positionMs:0,version:0};
                                                          // maxParticipants 10; participants [{userId:'u1',role:'HOST',connected:false}];
                                                          // inviteUrl matches /\/p\/[a-z0-9]{8}\?invite=/
test('create rejects unknown content', …)                // 400 'bad_content'
test('create rejects limit out of range', …)             // maxParticipants 1 and 51 → 400
test('create requires auth', …)                          // no token → 401 'unauthorized'
test('join with valid invite', …)                         // u2 joins → 200, participants include u2 GUEST, no inviteUrl, full false
test('join is idempotent', …)                             // u2 joins twice → one u2 row
test('join rejects bad invite', …)                        // 403 'bad_invite'
test('forwarded link works for another user', …)          // u3 uses same invite → 200
test('get party rejects non-participant', …)              // u4 never joined → 403 'not_participant'; unknown id → 404
test('APIs require token', …)                             // POST /parties, /join, GET /parties/:id without token → 401
test('user id in body is ignored', …)                     // u2 creates with body {userId:'u1', contentId:'bbb'} → hostId 'u2'
```

- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** repo (plain SQL, `pool.connect()` + `BEGIN/COMMIT` for transactions), service, routes.
- [ ] **Step 4: Run** → PASS; typecheck clean. Live check: `docker compose up --build -d`, open `http://localhost:3001/docs`, log in as u1, create, join as u2 from `http://localhost:3002/docs`.
- [ ] **Step 5: Commit** `feat: create, join and get party`.

---

### Task 4: Presence (Redis Lua)

**Files:**
- Create: `src/presence/presence.ts`
- Modify: `src/party/service.ts` (use `connectedUsers`)
- Test: `test/presence.test.ts`

**Interfaces:**
- Produces:
  - `type PresenceEntry = { connId: string; instanceId: string; role: Role }`
  - `claim(redis, a: { partyId; userId; connId; role: Role; instanceId; max: number }): Promise<{ status: 'ok' | 'full' | 'replaced'; oldConnId?: string }>`
  - `release(redis, a: { partyId; userId; connId }): Promise<{ released: boolean; role?: Role }>`
  - `connectedUsers(redis, partyId): Promise<Map<string, PresenceEntry>>`
  - `isConnected(redis, partyId, userId): Promise<boolean>`
  - `releaseInstance(redis, instanceId): Promise<Array<{ partyId: string; userId: string; role: Role }>>`: releases every entry listed in `instance:{id}:conns` (each via the release script, so only entries still owned by that conn are removed), returns those actually released, then deletes the index set.
- Keys (spec §8): hash `party:{id}:presence` (field userId → JSON entry); set `instance:{id}:conns` of `partyId|userId|connId`. Claim adds the index member (and on replace, removes the old one from the old instance's set); release removes it. Both are single Lua scripts (`redis.defineCommand`). Claim's full check: `guests = HLEN − (host field present ? 1 : 0)`; full when role is GUEST and `guests >= max − 1`.

- [ ] **Step 1: Write the failing tests**

```ts
test('claim ok then replaced returns old conn', …)        // claim c1 → ok; claim c2 same user → {status:'replaced', oldConnId:'c1'}
test('release by replaced conn is a no-op', …)           // release c1 → {released:false}; isConnected true; release c2 → {released:true, role:'GUEST'}
test('guest refused when guest seats full', …)           // max 3: g1,g2 ok; g3 → 'full'; host → ok even then
test('host seat kept free when host absent', …)          // max 3, no host: g1,g2 ok, g3 'full'
test('concurrent claims never exceed limit', …)          // max 3: 10 parallel guest claims → exactly 2 'ok'
test('releaseInstance releases only that instance', …)   // entries on i1 and i2; releaseInstance('i1') returns i1's; i2's remain
test('replace moves index to new instance', …)           // claim on i1 then same user on i2; releaseInstance('i1') returns []
```

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS (party-http tests still pass).
- [ ] **Step 5: Commit** `feat: atomic presence claim/release in Redis`.

---

### Task 5: Gateway, pub/sub fan-out, two instances

**Files:**
- Create: `src/bus.ts`, `src/gateway/gateway.ts`
- Modify: `src/server.ts` (second Redis connection for subscribe; create bus and gateway; attach to Fastify's `server` `upgrade`), `src/party/service.ts` (add `bus: Bus` to its deps; `publish`, `publishPresence`)
- Test: `test/gateway.test.ts`; helper additions in `test/helpers.ts`

**Interfaces:**
- Consumes: presence (Task 4), `PartyService.membership/get/participantsView` (Task 3).
- Produces:
  - `createBus(pub: Redis, sub: Redis): Bus`; `Bus = { publish(partyId, msg: ChannelMessage): Promise<void>; subscribe(partyId, handler: (msg: ChannelMessage) => void): Promise<void>; unsubscribe(partyId, handler): Promise<void> }`. Channel `party:{id}`; Redis `SUBSCRIBE` once per party per instance, `UNSUBSCRIBE` when the last handler goes.
  - `PartyService.publish(partyId, event: ServerEvent): Promise<void>`; `PartyService.publishPresence(partyId): Promise<void>` (sends `{type:'presence', participants}`).
  - `createGateway(deps: { service: PartyService; redis: Redis; bus: Bus; config: Config; onHostDisconnected(partyId: string): Promise<void> }): Gateway`; `Gateway = { handleUpgrade(req, socket, head): void; close(): Promise<void>; crash(): void }`. Path `/ws?partyId=&token=`; `ws` `WebSocketServer({ noServer: true, maxPayload: 4096 })`. Rejections are accepted then closed with 4004 so browsers see the code.
  - Connect sequence: verify token → `membership` (null → 4004) → `connId = randomUUID()` → `claim` (`full` → close 4003; `replaced` → `bus.publish(partyId, {kind:'kick', connId: oldConnId})`) → register locally → `bus.subscribe` (first local socket of the party) → send `hello` with `service.get(userId, partyId)` (C10: subscribe before reading) → `publishPresence`.
  - Bus handler: `event` → send to every local socket of that party; `kick` → close the local socket with that connId with 4001 and mark it replaced.
  - Close handler: unregister; `release`; if released → `publishPresence`, and if `role === 'HOST'` → `onHostDisconnected(partyId)` (no-op until Task 8). Unsubscribe when the last local socket of the party closes.
  - `test/helpers.ts`: `connectWs(inst, partyId, token, opts?: { autoPong?: boolean }): Promise<TestSocket>`; `TestSocket = { next(type: string, timeoutMs?: number): Promise<any>; send(obj: unknown): void; closed: Promise<{ code: number }>; close(): void; raw: WebSocket }` (`next` resolves the first not-yet-consumed message of that type, buffering others). `setupParty({ hostOn, max? }): Promise<{ partyId, invite, tokens: Record<string,string> }>` creates as u1 and logs in u1–u5.

- [ ] **Step 1: Write the failing tests** (two instances `A`, `B` started in `beforeEach`)

```ts
test('hello carries the party state', …)                       // host u1 on A → hello.instanceId === A.config.instanceId, hello.party.status 'LOBBY'
test('presence crosses instances', …)                          // host on A, guest u2 joins+connects on B → host gets presence with u2 connected:true
test('newer connection replaces older without host drop', …)   // host connects on A then on B → first closes 4001; no presence
                                                               // event with u1 connected:false is received by guest; isConnected(u1) true
test('party full rejects extra guest', …)                      // max 3: host + u2 + u3 connected; u4 join → full:true; u4 ws closes 4003
test('host can always connect to full party', …)               // max 3: u2,u3 connected, host absent → host connects ok
test('websocket rejects bad token and non-participant', …)     // forged token → 4004; u5 never joined → 4004; partyId 'nope' → 4004;
                                                               // connectedUsers(partyId) unchanged
test('guest disconnect frees seat and updates presence', …)    // max 3 full; u3 closes → host gets presence without u3; u4 now connects ok
```

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: websocket gateway with cross-instance fan-out`.

---

### Task 6: Start and playback

**Files:**
- Create: `public/sync.js`
- Modify: `src/party/service.ts` (`start`, `playback`), `src/party/repo.ts` (locked read/write), `src/http/routes.ts`
- Test: `test/sync.test.ts`, `test/playback.test.ts`

**Interfaces:**
- Produces:
  - `public/sync.js` (ES module, JSDoc types, imported by the server and the browser):
    - `expectedPositionMs(playback, nowMs, offsetMs, durationMs): number` = PLAYING ? `min(positionMs + (nowMs + offsetMs − updatedAt), durationMs)` : `positionMs`, floored at 0.
    - `needsSeek({ expectedMs, actualMs, buffering, toleranceMs = 1000 }): boolean` = `!buffering && |actualMs − expectedMs| > toleranceMs`.
  - `type PlaybackCommand = { action: 'play' | 'pause' | 'seek'; positionMs?: number }`
  - `PartyService.start(userId, partyId): Promise<PartyState>`; `PartyService.playback(userId, partyId, cmd): Promise<PartyState>`.
  - Both run in one transaction: `SELECT … FROM playback WHERE party_id = $1 FOR UPDATE` → party checks (`not_found` 404, `not_host` 403, start: `already_live` 409; playback: `party_not_live` 409) → `isConnected(hostId)` else 409 `host_not_connected` (D17, inside the lock) → write → COMMIT → publish.
  - `start`: LIVE, `started_at`, playback PLAYING at 0, version + 1, publish `{type:'started', party}`.
  - `playback`: `play`/`pause` use the server-computed position (C2); `seek` uses `positionMs` and keeps status; no-op (no version bump, no publish) when `play` on PLAYING or `pause` on PAUSED. Publish `{type:'playback', playback, reason:'host', serverTime}`.
  - Route schemas: `action` enum; `positionMs` integer ≥ 0 required when `action === 'seek'` (use `if/then`); `positionMs > durationMs` → 400 `bad_request`.

- [ ] **Step 1: Write the failing tests**

```ts
// test/sync.test.ts
test('expected-position math', …)        // PAUSED → positionMs; PLAYING {positionMs:1000, updatedAt:0}, now 2500, offset 0 → 3500;
                                         // offset 500 → 4000; clamps to duration; never below 0
test('drift over 1 s triggers seek', …)  // expected 5000, actual 6001 → true; actual 5900 → false
test('drift check ignores buffering', …) // expected 5000, actual 9000, buffering true → false
// test/playback.test.ts (host u1 on A, guest u2 on B, both connected)
test('start moves lobby to live and broadcasts', …)              // 200 LIVE, PLAYING@0 v1; guest gets 'started'
test('start rejected for guest', …)                              // 403 'not_host'
test('start rejected when already live', …)                      // 409 'already_live'
test('playback refused while host not connected', …)             // host socket closed → start and playback → 409 'host_not_connected'
test('host play/pause/seek reaches guests on other instance', …) // pause → guest playback PAUSED v2 reason 'host'; seek 30000 → v3
                                                                 // positionMs 30000 status PAUSED; play → v4 PLAYING
test('cross-instance playback delivered within 500 ms', …)       // time from POST to guest receipt < 500
test('guest cannot control playback', …)                         // 403 'not_host'
test('seek out of range rejected', …)                            // positionMs 596481 → 400; version unchanged
test('bad playback bodies rejected', …)                          // seek w/o positionMs, -1, 1.5, '10', action 'rewind' → 400 each; version unchanged
test('repeated play is a no-op', …)                              // play while PLAYING → 200, same version, guest gets no playback event in 300 ms
test('concurrent host commands keep versions strict', …)         // 5 parallel seeks → responses' versions are {2..6}; guest receives v6 last
test('late joiner gets current position', …)                     // start, wait 1200 ms, u3 joins → expectedPositionMs(p, serverTime, 0, dur) within 1200±500
test('reconnect gets changes made while away', …)                // guest closes; host seeks 60000; guest reconnects → hello playback v+1, positionMs 60000
```

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: start and host playback with versioned snapshot` (and `feat: shared sync math` separately if split).

---

### Task 7: Reactions with rate limit

**Files:**
- Create: `src/gateway/rateLimit.ts`
- Modify: `src/gateway/gateway.ts` (message handler)
- Test: `test/rateLimit.test.ts`, `test/reactions.test.ts`

**Interfaces:**
- Produces: `createTokenBucket(capacity: number, refillPerSec: number, now: () => number): { take(): boolean }`; `EMOJIS` constant in `src/gateway/gateway.ts`.
- Message handling: parse JSON (failure → `error` `bad_message`); `type !== 'reaction'` → `bad_message`; emoji not in `EMOJIS` → `bad_reaction`; bucket empty → `rate_limited`; else publish `{type:'reaction', emoji, userId, name, serverTime}` Errors are sent only to the sender; the socket stays open.

- [ ] **Step 1: Write the failing tests**

```ts
test('bucket allows burst then refills', …)                       // cap 5, 5/s, fake clock: 5 true, 6th false; +200 ms → 1 true
test('reaction reaches all including sender across instances', …) // u2 on B sends 🔥 → u1 (A) and u2 (B) both get reaction {emoji:'🔥', userId:'u2'}
test('cross-instance reaction delivered within 500 ms', …)
test('bad emoji rejected, socket open', …)                        // '💩' → error bad_reaction; then 👍 still delivered
test('reactions over rate limit rejected, socket open', …)        // 8 sends at once → 5 reactions, 3 error rate_limited; socket open
test('malformed messages rejected, socket open', …)               // 'not json', {type:'chat'} → bad_message; 5 KB frame → close 1009
```

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: emoji reactions with per-connection rate limit`.

---

### Task 8: Host drop: close and heartbeat

**Files:**
- Modify: `src/party/service.ts` (`handleHostDisconnected`), `src/gateway/gateway.ts` (heartbeat), `src/server.ts` (wire `onHostDisconnected`)
- Test: `test/host-drop.test.ts`

**Interfaces:**
- Produces: `PartyService.handleHostDisconnected(partyId: string): Promise<void>`: lock the playback row; if PAUSED or party in LOBBY, do nothing; else save PAUSED at `expectedPositionMs(…, now(), 0, duration)`, version + 1, COMMIT, publish `{type:'playback', playback, reason:'host_disconnected', serverTime}`. The gateway calls it in-process (spec §11 step 3: handled by the detecting instance); no channel message is needed.
- Heartbeat: every `heartbeatIntervalMs`, for each local socket: if `now − lastPongAt > heartbeatTimeoutMs` → `terminate()` (runs the normal close path), else `ping()`. `pong` updates `lastPongAt`.
- Tests use `heartbeatIntervalMs: 50, heartbeatTimeoutMs: 200`.

- [ ] **Step 1: Write the failing tests** (live party, host on A, guests u2 on B and u3 on A)

```ts
test('host clean close pauses everyone', …)            // host closes → u2 and u3 get playback PAUSED reason 'host_disconnected',
                                                       // positionMs ≈ elapsed (±300), version +1
test('host heartbeat timeout pauses everyone', …)      // host connected with autoPong:false → pause within 200+50+slack ms
test('host resumes from paused position', …)           // after drop, host reconnects: hello PAUSED at same positionMs; play → PLAYING from it
test('guest drop does not affect others', …)           // u3 closes → u2 gets presence only, no playback event in 300 ms, version unchanged
test('host drop in lobby changes nothing', …)          // lobby party, host closes → version still 0
```

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: pause on host disconnect and heartbeat timeout`.

---

### Task 9: Instance lease, sweep, crash, restart cleanup

**Files:**
- Create: `src/presence/lease.ts`
- Modify: `src/server.ts` (startup cleanup, lease and sweep timers, `crash()`), `src/gateway/gateway.ts` (`crash()`)
- Test: `test/instance-crash.test.ts`

**Interfaces:**
- Produces:
  - `renewLease(redis, instanceId, ttlMs): Promise<void>` (`SET instance:{id}:alive 1 PX ttl` + `SADD instances id`); `findDeadInstances(redis, selfId): Promise<string[]>` (members of `instances` other than self with no alive key); `forgetInstance(redis, id): Promise<void>` (`SREM`).
  - `startInstance` order: `releaseInstance(own id)` → for each released: `publishPresence`, host → `handleHostDisconnected` → `renewLease` → listen → timers: renew every `leaseIntervalMs`; sweep every `sweepIntervalMs` = for each dead id: `releaseInstance` → same handling → `forgetInstance`.
  - `Gateway.crash()`: stop heartbeat, set `crashed`, `terminate()` every socket with the close handler skipping release. `Instance.crash()`: stop timers (no lease renewal), `gateway.crash()`, close the HTTP server, `disconnect()` Redis and end the pool, with no cleanup.
- Tests use `leaseIntervalMs: 50, leaseTtlMs: 200, sweepIntervalMs: 50`.

- [ ] **Step 1: Write the failing tests**

```ts
test('host instance crash pauses party and guests stay connected', …)
  // host on A, u2 and u3 on B, live. A.crash() → within 1000 ms u2 gets playback PAUSED reason 'host_disconnected'
  // and presence with u1 connected:false; u2's socket is still open (no close event)
test('crashed instance guest seats are freed', …)
  // max 3, host on B, u2,u3 on A; A.crash() → within 1000 ms u4 can connect on B
test('restarted instance cleans up its leftovers', …)
  // u2 on A (instanceId 'x'); A.crash(); start A2 with instanceId 'x' immediately → connectedUsers has no u2 before any sweep
```

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** the whole suite → PASS.
- [ ] **Step 5: Commit** `feat: instance leases and crash takeover`.

---

### Task 10: Media serving and download script

**Files:**
- Create: `scripts/download-movies.sh`
- Modify: `src/http/app.ts` (static `public/` at `/`, `MEDIA_DIR` at `/media/` with `decorateReply: false`)
- Test: `test/media.test.ts`

**Interfaces:**
- `download-movies.sh`: `set -euo pipefail`; for each of `bbb.mp4 ← https://archive.org/download/BigBuckBunny_124/Content/big_buck_bunny_720p_surround.mp4` and `ed.mp4 ← https://archive.org/download/ElephantsDream/ed_hd.mp4`: skip if present, else `curl -fL --retry 3 -o media/<f>.part` then `mv`. Prints the credit lines.

- [ ] **Step 1: Write the failing tests** (test config points `mediaDir` at a temp dir holding a 1000-byte `bbb.mp4`)

```ts
test('serves media with range requests', …)  // Range bytes=0-99 → 206, content-range 'bytes 0-99/1000', 100 bytes
test('rejects unsatisfiable range', …)       // bytes=5000-6000 → 416
test('missing movie is 404', …)              // /media/ed.mp4 → 404
```

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. Then `npm run movies` and check `ls -l media/` shows 61878609 and 67801890 bytes.
- [ ] **Step 5: Commit** `feat: serve movies with range requests; download script`.

---

### Task 11: Minimal UI

**Files:**
- Create: `public/index.html`, `public/party.html`, `public/party.js`, `public/demo.html`, `public/style.css`
- Modify: `src/http/routes.ts` (`GET /p/:id` → `party.html`, `GET /demo` → `demo.html`)

**Interfaces:**
- Consumes: HTTP API, WS protocol, `public/sync.js`.
- `index.html`: choose user (`/dev/users`) → login → choose movie and limit (default 10) → create → shows invite URL, a link to open as host on app1 and a `/demo` link.
- `party.html?invite=&as=`: logs in as `as` (token kept **in memory only**: same-origin iframes in the demo grid share `sessionStorage`, so a stored token would let u1/u4 and u2/u3 overwrite each other and kick each other with 4001), shows a "Join party" button (needed for autoplay), then `POST /join` → WS. Shows: instance id, connection state, version, expected vs actual position and drift, host present/absent, participants, reaction buttons with floating reactions, lobby with "Start" for the host, host controls (play, pause, −10 s, +10 s, seek bar → `POST /playback`). Guests' `<video>` has no controls. Banners for 4001 "opened elsewhere", 4003 "party full" (retry button), 4004 "not allowed", and "host disconnected, paused".
- Sync loop exactly per spec §12 using `expectedPositionMs`/`needsSeek`; `buffering` = between `waiting` and `playing`/`canplay`, or `readyState < 3`. Resync via `GET /parties/:id` every 60 000 ms, on reconnect, on `visibilitychange` to visible. Reconnect backoff 1, 2, 4, 8, 10 s.
- `demo.html?party=&invite=`: 2×2 grid of iframes: host u1 on `http://localhost:3001`, u2 and u3 on `http://localhost:3002`, u4 on `http://localhost:3001`.

- [ ] **Step 1: Build the pages.**
- [ ] **Step 2: Verify by hand** with `docker compose up --build -d`: create a party, open `/demo`, start, pause, seek and play from the host frame; all frames follow within 1 s; drift shows ≤ 1 s once buffering ends; kill a guest frame's network (DevTools offline) and back → it resyncs. **All four demo frames stay connected as four different users** (presence lists u1–u4 connected; no frame shows "opened elsewhere"). Take a screenshot (Playwright) for the walkthrough.
- [ ] **Step 3: Commit** `feat: minimal UI to watch sync across instances`.

---

### Task 12: Metrics

**Files:**
- Create: `src/metrics.ts`
- Modify: `src/party/service.ts` and `src/gateway/gateway.ts` (`incr` calls), `src/http/routes.ts` (`GET /metrics`)
- Test: `test/metrics.test.ts`

**Interfaces:**
- `type MetricName = 'partiesCreated' | 'partiesStarted' | 'joins' | 'reactions' | 'playbackCommands' | 'hostDisconnects'`; `incr(redis, name): Promise<void>` (`HINCRBY metrics`); `readMetrics(redis): Promise<Record<MetricName, number> & { activeConnections: number }>`, where `activeConnections` sums `HLEN` over `SCAN MATCH party:*:presence`. Counted on: create, start, every successful join (C12), every accepted playback command that bumped the version, each broadcast reaction, each host-disconnect pause.

- [ ] **Step 1: Failing test** `metrics totals agree across instances`: u1 creates and joins (A), u2 joins (B), both connect, start, 2 playback commands, 3 reactions, host close → `GET /metrics` on A and on B both equal `{partiesCreated:1, partiesStarted:1, joins:2, reactions:3, playbackCommands:2, hostDisconnects:1, activeConnections:1}` (joins = host join + guest join).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: shared metrics counters`.

---

### Task 13: Walkthrough, README, requirement status

**Files:**
- Create: `docs/walkthrough.md`, `README.md`
- Modify: `docs/requirements.md`

- [ ] **Step 1: README:** what it is, prerequisites (Docker, Node 24), `npm ci && npm run movies && docker compose up --build`, URLs (`:3001/docs`, `:3001/`, `/demo`), `npm test` (needs `docker compose up -d postgres redis`), layout, links to the brief, design, plan, ADRs, requirements and reviews, and the movie credits: *Big Buck Bunny* © 2008 Blender Foundation, CC BY 3.0; *Elephants Dream* © 2006 Orange Open Movie Project / Blender Foundation, CC BY 2.5.
- [ ] **Step 2: Walkthrough**, a numbered script:
  1. every HTTP API from `/docs` (login, catalog, create, join, get, start, playback, metrics, health), with the host page open so start and playback succeed;
  2. host on app1 and a guest on app2: play, pause and seek sent from `/docs` visibly move both players;
  3. reactions from the UI;
  4. late join;
  5. reconnect (DevTools offline/online);
  6. host closes the tab, then resumes;
  7. party full with limit 3;
  8. `docker compose kill app1` with the host on app1: the guests on app2 pause within about 20 s; restart app1.
- [ ] **Step 3: Run everything:** `npm test` (full suite) and `npm run typecheck`; follow the walkthrough by hand. Mark each row of `docs/requirements.md` `pass`/`fail`, with the commit hash and date at the top.
- [ ] **Step 4: Commit** `docs: README, walkthrough, requirement status`.

## Review checkpoints (user, 4 Dec)

A fresh reviewer subagent reviews the branch **after Task 5, after Task 9, and after Task 13**. Each review's findings go in `docs/reviews/NN-after-task-N.md` with how each was resolved; fixes are separate commits.

After Task 13: code review of the whole branch, findings and resolutions in `docs/reviews/`, fixes as separate commits. Push only when the user approves.
