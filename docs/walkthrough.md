# Walkthrough

A script that shows every API working live, then every scenario from the brief: sync across two instances, late join, reconnect, the host dropping, a full party, and an instance crash. It takes about 15 minutes.

**Before you start:** `npm ci && npm run movies && docker compose up --build`. app1 is on http://localhost:3001 and app2 on http://localhost:3002. Each player is framed in its instance's colour: teal for app1, amber for app2.

## 1. Every HTTP API, live from the API explorer

1. Open http://localhost:3001/docs.
2. **`POST /dev/login`** with `{"userId": "u1"}`. Copy the `token`, click **Authorize** and paste it. You are now Asha (u1).
3. **`GET /catalog`** lists the two movies with their lengths in ms. **`GET /dev/users`** lists the 10 seeded users.
4. **`POST /parties`** with `{"contentId": "bbb"}`. The response is the party in `LOBBY`, playback `PAUSED` at 0, version 0, and an `inviteUrl`. Copy the party `id` and the `invite` value from the URL.
5. **`POST /parties/{id}/join`** with `{}`. The host needs no invite. The response is the same state plus `"full": false`.
6. **`GET /parties/{id}`** returns the current snapshot. Use it to show `serverTime`, and how `positionMs` plus elapsed time gives "where we are".
7. Try **`POST /parties/{id}/start`** now. It returns **409 `host_not_connected`**: a party can only play while its host is connected (D17). Keep the explorer open for step 2.

## 2. Host on app1, guest on app2: the API moves both players

1. In a new window, open the host page: `http://localhost:3001/p/{id}?invite={invite}&as=u1`, then click **Join party**. The frame is teal (app1) and the status strip says *connected*.
2. In another window, open the guest page on the **other instance**: `http://localhost:3002/p/{id}?invite={invite}&as=u2`, then click **Join party**. The frame is amber (app2). The host's participant list shows Ravi connected.
3. Back in the explorer, run **`POST /parties/{id}/start`**. Both players start from 0:00. Snapshot version is v1.
4. Run **`POST /parties/{id}/playback`** with `{"action": "pause"}`, then `{"action": "seek", "positionMs": 120000}`, then `{"action": "play"}`. Each call moves **both** players within a moment: the versions go v2, v3, v4, and the drift readout stays under 1 s.
5. Run **`POST /parties/{id}/playback`** as u2 (log in as u2 and authorize with that token). It returns **403 `not_host`**.
6. **`GET /metrics`** on either instance gives the same totals.

Shortcut: the home page (http://localhost:3001/) creates a party and links to the host page and the demo grid, which shows four players at once (u1 and u4 on app1, u2 and u3 on app2).

## 3. Reactions

On the guest page, click 🔥. It floats over **both** players, the sender's included, with the sender's name. Click quickly about ten times: after five, the guest sees *"Slow down: reactions are limited to five a second"*, and the socket stays open.

## 4. Late join

With the party playing, open a third window as u3 on either instance: `…/p/{id}?invite={invite}&as=u3`, then click **Join party**. The player starts at the party's current position, not at 0:00. Reactions sent before u3 joined are not replayed.

## 5. Reconnect

1. With the host on app1 and a guest on app2, run `docker compose restart app2`. The guest's status shows *reconnecting in 1 s*, then 2 s, then 4 s, and so on (the wait between tries is capped at 10 s).
2. While app2 is down, pause or seek from the host page (app1 is still up).
3. When app2 is back, the guest reconnects, picks up the latest snapshot (the version jumps), and seeks to the right spot. Refreshing the guest's tab does the same.

## 6. Host drops, then resumes

1. Close the host's window (or refresh it). Within a moment every guest pauses at the same position and sees *"The host disconnected. The party is paused until they come back."*
2. Reopen the host page and join. The host lands paused at that same position.
3. Press **Play** on the host page (or call `playback` with `play` from the explorer). Everyone continues from there.

A host whose network fails silently is caught by heartbeats: the server pings every 5 s and gives up after 15 s.

If the host comes back very quickly, the pause from their drop can land just after they reconnect. Press play once more. This is the safe side of the race (review 2, M1).

## 7. Party full (limit 3)

1. On the home page, create a party with **Seats: 3**. Open it as the host from the link it gives you.
2. Open the invite as u2 and as u3, each in its own window, and join. That's three people: the host plus two guests.
3. Open it as u4 and join. u4 sees *"The party is full. A seat frees up when someone leaves."* with a **Try again** button. The join response already said `"full": true`, and the WebSocket was closed with code 4003.
4. Close u3's window, then click **Try again** as u4. It works.
5. The host can always get back in, because one seat is kept for the host.

In the demo grid with a 3-seat party, one guest frame shows "party full". Which one depends on who connects last.

## 8. An instance crashes

1. Put the host on app1 and at least one guest on app2 (step 2 or the demo grid), with the party playing.
2. Run `docker compose kill app1`. app1 dies with no chance to clean up.
3. Within about 20 s (lease expiry plus one sweep), app2 frees app1's seats and **the guests on app2 pause** with "host disconnected". Their own connection never drops.
4. Run `docker compose start app1`. On startup, app1 clears anything it left behind. The host reopens their page and presses play.

## The same, scripted

`npm run smoke` runs steps 1 to 7 against the compose stack with WebSocket clients and prints each result. `node scripts/smoke.mjs crash` adds step 8 (it kills and restarts app1).

## Not shown here

Concurrent-command versioning, the exact heartbeat timing, and the race conditions fixed in review are covered by the automated tests (`npm test`). [`requirements.md`](requirements.md) maps each requirement to its tests.
