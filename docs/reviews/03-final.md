# Review 3: final, whole branch (b8ba9d9..bd59836)

Fresh reviewer (Opus), read-only. Suite 81/81 and typecheck clean on HEAD. The UI findings were reproduced in a real browser against the compose stack.

**Verdict:** ready to merge with fixes. No critical issues. The backend held up. All four important findings are in the UI, which earlier checkpoints had not seen.

## Important (fixed, each in its own commit)

| # | Finding | Fix |
|---|---|---|
| I1 | A tab closed with 4001 (replaced), 4003 (full) or 4004 (not allowed) kept playing the movie with sound from a stale snapshot, and ignored the host's pause. | The page stops for good on those codes. The player pauses and no longer resyncs until you join again. |
| I2 | Reflected XSS on `/demo`: the `party`, `invite` and `host` query values went unescaped into `innerHTML`. | The frames are built with DOM APIs and their URLs with `URLSearchParams`. |
| I3 | At the end of the movie, every client looped between 0:00 and the end, because `play()` on ended media restarts it. | The player doesn't restart once the party position reaches the end. |
| I4 | In a lobby party, "The party is full" was replaced within a second by the lobby text, so walkthrough step 7 showed the wrong message. | The lobby text is only written while connecting or connected. |

## Minor (M1 and M3 fixed afterwards; the rest deferred)

| # | Finding | Why deferred |
|---|---|---|
| M1 | A metrics `incr` that fails runs before `publish`, so a Redis error could skip a broadcast after the change was saved. | **Fixed after the review, at the user's request:** metrics are counted after publishing and never fail a request. Test: "a failing metrics counter never stops an event or a command". |
| M2 | Names, users and titles go into `innerHTML` on the party and home pages. | Today all of them come from seed SQL or the static catalog, and nothing can write them. Worth fixing before user-editable names exist. |
| M3 | `scripts/smoke.mjs` logged results but didn't assert them. The DEMO rows in `requirements.md` cited headless evidence for "shown in the UI". | **Fixed after the review, at the user's request:** smoke prints ✓/✗ for each of its 19 checks and exits 1 on any failure or timeout. Checked against a broken `/metrics` (exit 1), app2 down (exit 1), a healthy stack (exit 0) and crash mode (exit 0). The DEMO rows were re-checked by hand in the UI and their wording corrected. |
| M4 | The `force` flag on `started` in `party.js` isn't needed. | Harmless today. |
| M5 | The walkthrough's "gives up waiting longer than 10 s" reads as "stops retrying". | Wording fixed along with the docs update. |

## Declined to judge (executor's rulings)

- `/metrics` and `/health` don't need a token. NFR-2 exempts them; the spec's prose list is incomplete. **Stands.**
- `activeConnections` still counts a crashed instance's connections until the sweep, about 20 s (D16). **Stands.**
- `readMetrics` does a SCAN plus one HLEN per party. Fine at demo scale. **Stands.**
- The autoplay-blocked banner is re-set every second. Cosmetic. **Stands.**
- The cover hides the video during a brief reconnect while it keeps playing. Intended. **Stands.**
- The token travels in the WebSocket query string (C4). **Stands.**
- `demo.html` hard-codes localhost:3001/3002. Demo only. **Stands.**
- `hostDisconnects` counts only drops that actually paused (spec §11). **Stands.**
- Dev login lets anyone act as anyone (D3). **Stands.**
