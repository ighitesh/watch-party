# 4. One live connection per user per party; newest wins

- **Status:** accepted, 2026-12-04 (design decision D4)

## Context

A refresh or network switch opens a new socket before the server notices the old one is dead.

## Decision

A second connection replaces the first, which is closed with 4001 "replaced". A replaced connection's close never counts as a disconnect.

## Consequences

A user cannot watch one party on two devices at once. Overrides the brief's multi-device note (C14).
