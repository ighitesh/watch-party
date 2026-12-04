# 2. Postgres for state, Redis for pub/sub and presence

- **Status:** accepted, 2026-12-04 (design decision D2)

## Context

Two instances must share party state and fan out events.

## Decision

Postgres holds users, parties, participants and the playback snapshot (one versioned row per party, overwritten). Redis holds only per-party pub/sub channels and presence.

## Consequences

Postgres is the source of truth; losing Redis loses only who-is-connected and in-flight events, which clients recover by resync.
