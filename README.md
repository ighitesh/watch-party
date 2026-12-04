# Watch Party

A working backend for **Watch Party**: a host starts a synchronized viewing session for a movie, friends join through a link, everyone follows the host's play, pause and seek, and anyone can send emoji reactions. It runs as **two server instances** behind one shared Postgres and Redis, so you can see sync, late joins, reconnects, the host dropping and even a server crashing.

The design came out of a system-design round. [`BRIEF.md`](BRIEF.md) is the source of truth; everything after it is in [`docs/`](docs).

## Run it

Needs Docker and Node 24.

```bash
npm ci
npm run movies          # one-time: downloads two open movies (~130 MB) into media/
docker compose up --build
```

| Open | For |
|---|---|
| http://localhost:3001/ | create a party, then open it as host or open the demo grid |
| http://localhost:3001/docs | API explorer: call every HTTP API live (app2 has the same at :3002) |
| http://localhost:3001/demo?party=…&invite=…&host=u1 | four players side by side: two on app1, two on app2 (the home page builds this link) |

Both instances log every request (method, url, status, response time) as JSON, except the movie's range requests under `/media/`: `docker compose logs -f app1 app2`. Set `LOG_REQUESTS=1` to get the same when running `npm start` yourself; it's off by default, which keeps test output clean.

Log in as any of the 10 seeded users (`u1` to `u10`) with `POST /dev/login`; every account can host.

[`docs/walkthrough.md`](docs/walkthrough.md) is a step-by-step script that shows every API and every scenario.

## How it works

```
browser ──HTTP+WS──▶ app1 (:3001) ─┐        ┌─ Postgres: parties, participants, playback snapshot (one versioned row per party)
browser ──HTTP+WS──▶ app2 (:3002) ─┴────────┴─ Redis: per-party pub/sub, who is connected, instance leases, metrics
```

- **Playback** is a snapshot (`PLAYING`/`PAUSED`, position, timestamp, version). Only the host's `POST /parties/{id}/playback` changes it. The server locks the row, bumps the version, saves it and publishes it, and both instances push it to their sockets. Clients compute the current position from the snapshot and seek only when more than 1 s off (time spent buffering doesn't count).
- **One live connection per user per party.** The newest one wins and the older one is closed with code 4001.
- **The host's seat is always free.** Guests are refused at `limit − 1` connected guests. Seats are claimed atomically in Redis.
- **Host drop:** when the socket closes or misses heartbeats, the party pauses at the right spot until the host presses play. Playing always implies the host is connected.
- **Instance crash:** each instance renews a lease. The survivor frees the dead instance's seats and pauses its hosts' parties. Every sweep also pauses any playing party whose host isn't connected.

## Tests

```bash
docker compose up -d postgres redis
npm test             # 81 tests: unit, HTTP, and end-to-end with two in-process instances
npm run typecheck
npm run smoke        # 19 checks against the running compose stack, exits 1 on any failure; `node scripts/smoke.mjs crash` also kills app1
```

[`docs/requirements.md`](docs/requirements.md) maps every requirement to the tests that prove it.

## Project record

| | |
|---|---|
| Brief | [`BRIEF.md`](BRIEF.md) |
| Design (approved 4 Dec) | [`docs/superpowers/specs/2026-12-04-watch-party-design.md`](docs/superpowers/specs/2026-12-04-watch-party-design.md) |
| Implementation plan | [`docs/superpowers/plans/2026-12-04-watch-party.md`](docs/superpowers/plans/2026-12-04-watch-party.md) |
| Decisions (ADRs) | [`docs/decisions/`](docs/decisions) |
| Requirements → tests → status | [`docs/requirements.md`](docs/requirements.md) |
| Code reviews and fixes | [`docs/reviews/`](docs/reviews) |

The git history follows the plan: each task is a `test:` commit with failing tests, then a `feat:` commit that makes them pass. Review fixes are separate `fix:` commits.

## Layout

```
src/http        Fastify routes, auth, API docs, static files
src/party       party service (the only writer of Postgres state) and SQL
src/gateway     WebSocket gateway: connect, heartbeats, reactions, fan-out
src/presence    Redis presence (Lua claim/release) and instance leases
public/         minimal UI; public/sync.js is shared with the server
migrations/     numbered SQL, applied by scripts/migrate.ts
test/           Vitest suites
```

## Not built (by design)

Chat, live streams, real authentication (the dev login stands in), host transfer, a leave endpoint (disconnecting is leaving), scheduled parties and stored reactions. See the brief, section 3.

## Movie credits

- *Big Buck Bunny* © 2008 Blender Foundation, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), peach.blender.org
- *Elephants Dream* © 2006 Orange Open Movie Project / Blender Foundation, [CC BY 2.5](https://creativecommons.org/licenses/by/2.5/), orange.blender.org

Both are downloaded from archive.org by `scripts/download-movies.sh` and are not stored in this repository.
