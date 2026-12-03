# Watch Party: requirements and how we prove them

Source: [`BRIEF.md`](../BRIEF.md) sections 3 and 8, as refined by the [design](superpowers/specs/2026-12-04-watch-party-design.md) (decisions D1–D19).

**How this file is used**
- **Done when:** the checkable condition that means the requirement is met.
- **Tests:** the automated tests that prove it. Planned names for now; each becomes a link to `test/…` when the test is written.
- **Status:** `not run` until the end of the build. Then each row is marked `pass` or `fail` from a full test run, with the commit it was run on.

## Functional requirements

| # | Requirement | Done when | Tests | Status |
|---|---|---|---|---|
| FR-1 | **Create party.** Any user (all accounts are subscribed) creates a party for one title. | `POST /parties` with a catalog id returns 201 with the party in LOBBY, playback PAUSED at 0 (version 0), the host as a participant, and an `inviteUrl`. An unknown title or a limit outside 2–50 returns 400. No token returns 401. | [create returns lobby party with invite link](../test/party-http.test.ts) <br>[create rejects unknown content](../test/party-http.test.ts) <br>[create rejects limit out of range](../test/party-http.test.ts) <br>[create requires auth](../test/party-http.test.ts) | not run |
| FR-2 | **Invite and join; leave.** The link belongs to the party; anyone with an account and the link can join. **Guests leave by disconnecting. There is no leave endpoint** (D5). | `POST /join` with the right invite registers the caller and returns the current state. Calling it again (refresh, second tab) returns the same membership without duplicating it. A wrong invite returns 403. When a guest's connection closes, everyone gets a `presence` event without that guest, and the seat is free again. | [join with valid invite](../test/party-http.test.ts) <br>[host joins own party without invite](../test/party-http.test.ts) <br>[join is idempotent](../test/party-http.test.ts) <br>[join rejects bad invite](../test/party-http.test.ts) <br>[forwarded link works for another user](../test/party-http.test.ts) <br>[guest disconnect frees seat and updates presence](../test/gateway.test.ts) | not run |
| FR-3 | **Start.** The party opens in a lobby; the host moves it to live. | `POST /start` by the connected host moves LOBBY to LIVE, sets playback to PLAYING at 0, and pushes `started` to every connected participant on both instances. A guest gets 403; a second start gets 409. | start moves lobby to live and broadcasts; start rejected for guest; start rejected when already live | not run |
| FR-4 | **Synchronized playback.** Guests follow the host's play, pause and seek; only the host controls playback. | Each accepted `POST /playback` bumps the version by 1 and reaches every participant on both instances as a `playback` event with the new snapshot. A guest gets 403. A seek outside 0–duration gets 400. Play while already playing changes nothing (no version bump). | host play/pause/seek reaches guests on other instance; guest cannot control playback; seek out of range rejected; repeated play is a no-op | not run |
| FR-5 | **Emoji reactions.** A reaction reaches everyone, sender included. | A reaction sent on the WebSocket reaches every connected participant on both instances, including the sender. An emoji outside the allowed set gets an `error` event (`bad_reaction`) and the socket stays open. More than ~5/s from one connection gets `rate_limited` for the excess and the socket stays open (D18). | reaction reaches all including sender across instances; bad emoji rejected, socket open; reactions over rate limit rejected, socket open | not run |

## Non-functional requirements

| # | Requirement | Done when | Tests | Status |
|---|---|---|---|---|
| NFR-1 | **Low latency.** Playback actions and reactions arrive promptly. | In the end-to-end tests, a playback command or reaction reaches a client on the other instance within 500 ms on a local machine. Clients never need to poll for playback changes. | cross-instance playback delivered within 500 ms; cross-instance reaction delivered within 500 ms | not run |
| NFR-2 | **Access control.** Joining needs an account and a valid invitation. Identity always comes from the token. | Every API except dev login, catalog, media, health and metrics returns 401 without a valid token. Join needs the invite. A WebSocket without a valid token, or from a user who never joined, closes with 4004. `GET /parties/{id}` by a non-participant returns 403. A user id in a request body is ignored. | [APIs require token](../test/party-http.test.ts) <br>[forged or malformed tokens are rejected](../test/auth.test.ts) <br>[join rejects bad invite](../test/party-http.test.ts) <br>[get party rejects non-participant](../test/party-http.test.ts) <br>[user id in body is ignored](../test/party-http.test.ts) <br>[websocket rejects bad token and non-participant](../test/gateway.test.ts) | not run |
| NFR-3 | **Late join and reconnect.** Someone who joins late or reconnects lands at the party's current position. | A guest joining a party that has been playing for N s gets a snapshot whose computed position is N s (±0.5 s). A client that drops and reconnects gets the latest snapshot in `hello`, including changes made while it was away. A second connection by the same user replaces the first (4001), with no presence flicker and no host drop (D4). In the UI, a late joiner's player starts at the party's position (walkthrough). | [newer connection replaces older without host drop](../test/gateway.test.ts) | not run |
| NFR-4 | **Host departure.** If the host leaves or drops, playback pauses for everyone, then continues from the same point when the host presses play. Playing implies the host is present. | Host clean close: everyone gets `playback` PAUSED with `reason: host_disconnected` at the computed position. Host silent (stops answering pings): the same within the heartbeat timeout. Host's instance crashes: the same within about 20 s, with guests on the other instance staying connected (D16). When the host reconnects, the state is still PAUSED at that position; the host's play continues from it. `start`/`playback` return 409 `host_not_connected` while the host is not connected (D17). | host clean close pauses everyone; host heartbeat timeout pauses everyone; host instance crash pauses party and guests stay connected; host resumes from paused position; playback refused while host not connected; restarted instance cleans up its leftovers | not run |
| NFR-5 | **Availability.** One guest leaving or dropping doesn't disturb anyone else. | When a guest disconnects or times out, the others get only a `presence` update: no playback event, no version bump, no disconnects. | guest drop does not affect others | not run |

## Agreed limits (from BRIEF section 8 and the design)

| # | Requirement | Done when | Tests | Status |
|---|---|---|---|---|
| L-1 | **Participant limit** counts users connected right now: default 10, hard cap 50, host counted, **host seat always kept** (D6). | With limit 3 and the host plus 2 guests connected, a third guest's join returns `full: true` and its WebSocket closes with 4003. Simultaneous connects never exceed the limit. When all guest seats are taken, the host can still connect. | [party full rejects extra guest](../test/gateway.test.ts) <br>[host can always connect to full party](../test/gateway.test.ts) <br>[guest refused when guest seats full](../test/presence.test.ts) <br>[host seat kept free when host absent](../test/presence.test.ts) <br>[concurrent claims never exceed limit](../test/presence.test.ts) | not run |
| L-2 | **Heartbeat:** ping every 5 s, disconnect after 15 s without a pong (D7). | Covered by the NFR-4 heartbeat test, run with shortened timers. | (see NFR-4) | not run |
| L-3 | **Client resync and drift:** resync every 60 s, on reconnect and on focus; seek when more than 1 s off; buffering is not drift (D10). | The client sync helper seeks only when off by more than 1 s and not while buffering (unit tested). Checked by hand in the UI with the walkthrough. | drift check ignores buffering; drift over 1 s triggers seek; expected-position math | not run |
| L-4 | **Metrics:** counters shared across instances (D13). | After a scripted session across both instances, `GET /metrics` on either instance returns the same totals that match what happened. | metrics totals agree across instances | not run |

## Demonstration (checked by hand with `docs/walkthrough.md`)

| # | Done when | Status |
|---|---|---|
| DEMO-1 | Every HTTP API is called live from `/docs`, and reactions are sent from the UI. | not run |
| DEMO-2 | With the host on app1 and a guest on app2, play/pause/seek sent from `/docs` visibly moves both players. | not run |
| DEMO-3 | Late join, reconnect, host drop and resume, party full (limit 3), and killing the host's instance can each be shown in the UI. | not run |
