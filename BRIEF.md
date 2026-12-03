---
title: "Watch Party — design round summary"
type: brief
status: active
created: 2026-12-03
tags: [watch-party, interview, requirements]
---

# Watch Party: design round summary

This brief records what was agreed in the Watch Party system design round (1 Dec 2026), plus the scope decided for the build afterwards. **It is the source of truth for the build.**

`~/Downloads/Watch Party Feature.pdf` holds the original problem statement and the notes typed during the call. Where the two differ, this brief wins; section 7 lists the differences.

## 1. Context

- **What:** a system design round for JioHotstar. The problem was "Watch Party": a subscribed user hosts a synchronized viewing session, and friends join through a link and react.
- **Build scope, decided 3 Dec:**
  - on-demand video only (no live streams);
  - a built-in catalog of open movies;
  - no chat;
  - runs locally.

## 2. The problem as given (PDF)

1. Users can create a watch party and invite others.
2. Participants watch the same content in sync.
3. Participants interact through reactions, emojis, chat or other light social features during playback.
4. Support both VOD and live content.
5. Handle users who join a session late.
6. Share invites through links.
7. Measure success with metrics.
8. Keep the experience consistent across all devices a user is logged into.

## 3. Agreed scope

**In scope**

| # | Requirement |
|---|---|
| FR-1 | **Create party.** A subscribed user (the host) creates a party for one title. The response includes the invite link. |
| FR-2 | **Invite and join.** The invite link belongs to the party, not to a person. Anyone who has it, including through a forwarded link, can join with a valid account. Guests can also leave. |
| FR-3 | **Start.** A party opens in a lobby, so invites can go out an hour or two before it starts. The host starts it, which moves it from lobby to live. |
| FR-4 | **Synchronized playback.** Guests follow the host's play, pause and seek. Only the host controls playback. |
| FR-5 | **Emoji reactions.** A reaction reaches everyone in the party, including the sender (like a thumbs-up in Google Meet). |
| NFR-1 | **Low latency.** Playback actions and reactions reach participants promptly. |
| NFR-2 | **Access control.** Joining needs an account and a valid invitation. Guests need an account, not a subscription. |
| NFR-3 | **Late join and reconnect.** Someone who joins late or reconnects lands at the party's current position: if the movie is half over, they see the second half. |
| NFR-4 | **Host departure.** If the host leaves or drops, the video pauses for everyone. When the host is back, it continues from the same point. Host rights never pass to anyone else, because the host's subscription is what entitles the party to the content. |
| NFR-5 | **Availability.** One guest leaving or dropping does not disturb anyone else. |

**Out of scope**

- Chat: skipped for now; reactions only.
- Voice and video calls.
- Platforms other than Hotstar.
- Transferring host rights.
- How authentication works: the caller's identity simply comes from an auth token.
- Live streams: dropped for the build on 3 Dec.

**In the problem statement but not discussed in the call**

- **Live content:** out of the build (above).
- **Metrics:** see section 8 for a proposal.
- **Multi-device consistency:** the call only covered "a second tab". It follows from the design anyway: every tab or device that opens the link calls join, the state lives on the server, and every connection a user has receives every broadcast.

## 4. Core entities

| Entity | Meaning | Key fields |
|---|---|---|
| User | An account. A subscribed user can host. | id, name, subscribed |
| Party | The viewing session. It belongs to the host and holds the content, the participants and a participant limit. | id, hostId, contentId, status (LOBBY / LIVE), maxParticipants, invite token |
| Participant | A user's membership in one party. It is a separate entity, not a role on the user, because the same user can host one party and be a guest in another. | partyId, userId, role (HOST / GUEST), connected |
| PlaybackState | The party's current position and play/pause state. **One record per party, overwritten on each change (not an append-only log).** Every accepted change bumps the version. Only the host's commands, and the server's pause when the host drops, change it; guests never write to it. | status (PLAYING / PAUSED), position, timestamp, version |
| Invitation | The party-specific link. | the invite token on the party |

## 5. API

The caller's identity always comes from the auth token, never from the request body.

| Endpoint | Caller | Behaviour |
|---|---|---|
| `POST /parties` | Host (subscribed) | Body: the content, plus optional settings (for example the participant limit). It takes **no list of invitees**: creating a party and inviting people are separate steps. Returns the party and its invite link. |
| `POST /parties/{id}/join` | Anyone with the link | Takes the account (from the token) and the invitation. **Called every time the link is opened:** first visit, refresh, second tab, another device. It is idempotent: it registers the user as a participant if needed and always returns the current party state (lobby, or live with the playback position), so the client can show the lobby or sync. The account and the invitation are checked on every call. |
| `POST /parties/{id}/start` | Host | Moves the party from lobby to live and returns the updated party state. |
| `POST /parties/{id}/playback` | Host | Takes a play, pause or seek action. The party service checks the caller is the host, updates the playback state (new timestamp, version + 1), broadcasts it and returns the updated state. |
| `GET /parties/{id}` | Participants | Returns the party state: lobby or live, play or pause, the position and how much has elapsed. Used to fetch the latest snapshot on reconnect and for periodic resync. |
| Reaction (WebSocket message) | Participants | Sent over the party's WebSocket with the emoji. The server checks the token, the reaction and the sender, then broadcasts it to the whole party, sender included. |

## 6. Real-time design

**WebSocket gateway**

- Every participant, host and guests alike, holds a WebSocket to a gateway. On connect, the gateway ties the socket to its party and role, and keeps that mapping in its own memory, not in the database.
- Events are typed. Playback events flow from the host to everyone; reactions flow from any participant to everyone. Both are routed by party ID and event type.
- Each party has a **shared pub/sub channel**, so several gateway instances can fan out. Say the host is on instance 1 and the guests are on instance 2: instance 1 publishes to the party's channel, and instance 2, which subscribes to it, pushes the event to its local sockets.

**Playback**

- The host does **not** send its position every second. It sends only discrete play, pause and seek commands.
- Every command goes through the **party service**, which is the source of truth; changing the host's own player is not enough. The service:
  1. validates the command;
  2. stamps it with a timestamp and a new version;
  3. saves the snapshot;
  4. publishes status, position, timestamp and version on the party's pub/sub channel, and every gateway pushes it to its sockets.
- Each client moves its progress bar locally from the last snapshot. It resyncs with the server periodically ("every minute or two") and whenever it reconnects. The version lets a client tell a newer snapshot from an older one.

**Host disconnect**

- The gateway detects the host's socket closing. A clean close is not enough on its own, because a network failure can leave a connection half open. So **ping/pong heartbeats** run as well, and several missed beats count as a disconnect.
- On disconnect, the gateway publishes a *host disconnected* event on the party's channel. The party service consumes it, confirms the host is gone, and then:
  1. computes the current position from the saved snapshot;
  2. marks playback paused and bumps the version;
  3. publishes the new state to every guest through the gateways.
- When the host returns, they can resume from that point.

**Reconnect and late join**

1. The client fetches the latest snapshot from the party service.
2. It reattaches its playback and reaction subscriptions through the gateway, and receives live events from then on.

**Reactions are ephemeral.** Reactions sent while a client was away are lost on purpose: a reaction belongs to its moment, so a stale one is pointless. Playback is never lost this way, because the client always fetches the snapshot on reconnect.

## 7. Where this differs from the PDF

1. **Join flow.** The first answer in the call was "POST /join once, then GET on refresh". It was revised: every link open (first visit, refresh, second tab) calls the idempotent `POST /join`, because the account must be re-checked each time and the client cannot tell a first join from a rejoin. GET is only for reconnect snapshots and periodic resync.
2. **Playback authority.** The PDF diagram already routes the host's play, pause and seek through the gateway to the party service and the playback-state DB. The call made explicit that every host command must update that saved snapshot, rather than only the host's own player. That way the server always knows where to pause if the host disappears.
3. **Host-disconnect detection** (socket close plus heartbeats → event → server-side pause) is not in the PDF. The PDF states only the requirement.
4. **Cross-instance fan-out** through a shared pub/sub channel is not in the PDF diagram, which shows a single "party connections" broadcaster.
5. **Invites.** The PDF says "party-specific link". The call settled what that means: a forwarded link works for anyone with an account.
6. **Create party** takes no list of invitees and returns the invite link.
7. **Reactions.** The PDF lists `POST /parties/{id}/reactions` but describes it as a message on the real-time channel. The agreed transport is the WebSocket.
8. **Stale reactions are not replayed** to late joiners or reconnecting clients.

## 8. Open questions: proposed defaults, not yet confirmed

The call left these open. The values below are proposals to confirm in the design phase. Record each confirmed answer as a decision (ADR).

| Question | Proposed default |
|---|---|
| Maximum participants per party | Default 10, set at create time, hard cap 50. The host counts toward it. Enforced atomically, so simultaneous joins can't exceed it. |
| Heartbeat interval and timeout | Ping every 5 s; disconnected after 15 s without a pong. |
| How often clients resync | Every 60 s, plus on reconnect and when the tab regains focus. |
| Drift tolerance | Seek when the local player is more than 1 s off the expected position. |
| How the host's commands travel | `POST /parties/{id}/playback`, as in the API list. The diagram draws them through the gateway; both routes end in the party service. |
| Host returns after a drop | The party stays paused at the saved point until the host presses Resume, which continues for everyone. This is safer than auto-resuming while the host's player is still loading. |
| Are reactions stored? | No. They are only counted for metrics. |
| Scheduled parties | No scheduler. "Create now, start later" (the lobby) covers it. |
| Metrics | Counters for parties created and started, joins, reactions, playback commands, host disconnects and active connections. |

**Not specified in the call; the design phase must define these:**

- request and response shapes;
- the WebSocket event format;
- the sequence flows for create → join → start → playback, late join, reconnect, and host disconnect → resume.
