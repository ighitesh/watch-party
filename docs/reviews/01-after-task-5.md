# Review checkpoint 1: after Task 5

- **Date:** 2026-12-05
- **Range reviewed:** `b8ba9d9..17fd42a` (Tasks 1–5: skeleton, auth, party HTTP API, Redis presence, WebSocket gateway)
- **Reviewer:** fresh subagent (Opus), read-only, with probe scripts against in-process instances
- **Verdict:** "With fixes". The design and Redis primitives are sound. One oversized frame could kill an instance, and two connect-time races reproduced in about half of the probe runs.

## Findings and resolutions

Severity is the reviewer's label, re-graded by what a user would get. Every fix has a regression test that failed first (commit `e2023b5`), then a separate fix commit.

| # | Finding | Grade | Resolution | Test (RED → GREEN) | Fix commit |
|---|---|---|---|---|---|
| C1 | No `'error'` listener on server sockets: one frame over 4 KB (or any invalid frame) threw an uncaught exception and killed the instance. | Critical | Fixed: `ws.on('error')` added; `ws` itself closes the socket with 1009/1002. | `gateway.test.ts` › oversized frame closes only that socket and the instance survives | `0b3fbd2` |
| I1 | A socket closing quickly while another socket of the same party waited on the channel subscribe deleted the party's set and unsubscribed, leaving the waiting socket deaf (117/200 probe runs). | Important | Fixed: sockets join the local set synchronously; one shared `ready` promise per party; unsubscribe only when that set is empty. | `gateway-races.test.ts` › a quick close on the same instance does not leave another socket deaf | `4b87b8c` |
| I2 | Near-simultaneous connects of one user: the kick reached an instance not yet subscribed, leaving two live sockets (73/150 probe runs). Breaks D4. | Important | Fixed: after subscribing, the gateway re-reads the presence entry and closes itself with 4001 if it no longer owns the seat. | `gateway-races.test.ts` › near-simultaneous connects of one user leave exactly one live socket | `12951f4` |
| I3 | A failure after `claim` (publish or subscribe throwing) closed with 1011 but never released the seat, so a host would look connected forever. | Important | Fixed: the connection is tracked as soon as the claim succeeds, so the close handler always releases it. | `gateway-races.test.ts` › a failure after claiming releases the seat | `6a4c483` |
| M1 | `onClose` awaited unsubscribe before release; a failing unsubscribe or presence publish would skip the host-drop pause. | Minor → fixed with I3 | Order is now release → host drop → presence, with unsubscribe in `finally`. | covered by the I3 test and the Task 8 host-drop tests | `6a4c483` |
| M2 | A connection attempt abandoned during the membership check still claimed the seat and kicked the user's working socket with 4001, and clients don't reconnect after 4001, so the user was stranded. | Minor → **re-graded Important** (the user loses their working tab) | Fixed: stop before claiming if the socket already closed. | `gateway-races.test.ts` › an abandoned connect attempt does not kick the working socket | `ad43ac8` |
| M3 | `close()` only closes registered sockets; a socket mid-connect at shutdown can leak its seat. | Minor | Deferred: restart cleanup (Task 9) releases it. | – | – |
| M4 | `releaseInstance` deletes the whole index after reading it, so a member added in between is lost. | Minor | Carried into Task 9 (sweep): drop the `DEL`, since Release already removes each member. | Task 9 | – |
| M5 | `Dockerfile` copies an empty, untracked `public/`. | Minor | Resolves in Task 6 (`public/sync.js`). | – | – |
| M6 | No `pool.on('error')`: a Postgres restart would crash both instances. | Minor → **re-graded Important** (both instances go down) | Fixed: idle-client errors are logged; the pool discards the client. | `db-pool.test.ts` › a dropped idle connection does not crash the process | `9127baf` |
| M7 | Host's `POST /join` with no body returned 400, though the spec says the host may omit it. | Minor → **re-graded Important** (documented call fails) | Fixed: a missing body defaults to `{}`. | `party-http.test.ts` › host join with no body at all | `c3e1e08` |
| M8 | Unknown routes return Fastify's default 404 body, not the error envelope. | Minor | Deferred. | – | – |
| M9 | One throwing bus handler stops delivery to the others. | Minor | Deferred (only this app publishes). | – | – |

**Carried forward:** Task 7 attaches the `message` handler at connect time and answers `bad_message` until registration finishes, so a reaction sent right after `open` is never silently dropped (reviewer recommendation 3).

## Reviewer's "declined to judge" list, with rulings

All stand as out of scope: default `TOKEN_SECRET` and non-expiring dev tokens (D3); no "not subscribed" check (D3: everyone is subscribed); invite compared with `!==` (24 random bytes, auth hardening out of scope); party-id modulo bias (ids aren't secrets); events lost while the Redis subscriber reconnects (covered by client resync, D10); Lua touching undeclared keys (single-node Redis, documented); lowercase `bearer` (no client sends it); slow graceful shutdown with a stuck peer (demo only).

**Suite after fixes:** 39/39 passing, three consecutive runs; `tsc --noEmit` clean.
