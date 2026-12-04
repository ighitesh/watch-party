# Review checkpoint 2: after Task 9

- **Date:** 2026-12-05
- **Range reviewed:** `e26fab0..b012cea` (Tasks 6–9: start and playback, reactions, host drop and heartbeat, instance leases and crash takeover)
- **Reviewer:** fresh subagent (Opus), read-only, with four probe scripts against in-process instances
- **Verdict:** "With fixes". The D17 lock ordering is correct for the normal close and heartbeat paths, and every review-focus item has a passing test. Two reproduced failure paths could leave a connected host locked out, or a party playing with no host.

## The flaky test in Task 9

During Task 9 the full suite failed once, in two tests. Both causes were in the tests: a fixed 30 ms sleep raced the first socket's claim, and the 200 ms test heartbeat and lease were too tight for a process shared by the tests and both servers. Both were fixed in `b012cea`. The reviewer agreed with that diagnosis and added that the flake had exposed a real product gap: nothing recovered after a false sweep. That gap is I1 below.

## Findings and resolutions

Every fix has a regression test that failed first (`git log --grep 'review 2'`), then a separate fix commit.

| # | Finding | Grade | Resolution | Test (RED → GREEN) |
|---|---|---|---|---|
| I1 | If a live instance's lease lapsed (a stall of 10 s or more, a Redis partition, or Redis data loss), it got swept, but its sockets stayed open with no presence. The connected host got `409 host_not_connected` on every command until they reloaded, and freed seats could be taken twice. | Important | Fixed: lease renewal uses `SET … GET`, so an instance notices its lease had lapsed. It then closes every local socket with **1012**, and clients reconnect and claim their seats again. The test reset was changed to keep lease keys. | `self-healing.test.ts` › an instance whose lease lapsed drops its sockets so they reconnect and reclaim |
| I2 | Takeover released every seat first, then paused parties in a loop. One failed pause (e.g. a Postgres blip) aborted the loop, and the instance was then forgotten, so the remaining parties played on with no host. `onClose` had the same gap for a single host. | Important | Fixed: each party's takeover is handled on its own, and **every sweep now pauses any LIVE+PLAYING party whose host has no presence**. That check runs again inside the row lock, so it never overrides a host who has just come back. This also repairs presence lost to Redis data loss. | `self-healing.test.ts` › one failed pause during takeover does not abandon the other parties; › a playing party whose host has no presence gets paused |
| M1 | A slow host-drop pause can land after the host has reconnected and pressed play. | Minor | No change: it fails safe (the host presses play again) and matches C9/D8. Noted in the walkthrough. | – |
| M2 | The queue of messages sent before registration has no size limit. | Minor | Deferred: the rate limit still applies, and registration takes milliseconds. | – |
| M3 | Message-handler failures are logged as "close handler failed", and the sender gets no error. | Minor | Deferred. | – |
| M4 | A sweep in progress can catch an instance that just restarted with the same id. | Minor | Deferred: the window is one Redis round trip, and the next renewal re-adds the id within 5 s. | – |
| M5 | A type export sits among the imports in `service.ts`. | Minor | Deferred. | – |

## Reviewer's "declined to judge" list, with rulings

All stand: `gateway.close()` drain with late connects (checkpoint-1 code; falls back to the crash path); two processes sharing one `INSTANCE_ID` (misconfiguration); invalid UTF-8 closes with 1007 (required by the RFC); the token bucket under a clock jump, and skew between instances (C3: one machine clock); events lost while the Redis subscriber reconnects (client resync, D10); Lua touching undeclared keys (single-node Redis); the `hostDisconnects` metric (Task 12); UI handling of 1012 and `host_disconnected` (Task 11: the UI treats 1012 like any other drop and reconnects).

**Suite after fixes:** 76/76 passing, five consecutive runs; `tsc --noEmit` clean.
