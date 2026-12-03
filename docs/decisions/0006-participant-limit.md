# 6. Participant limit with a reserved host seat

- **Status:** accepted, 2026-12-04 (design decision D6)

## Context

Seats are live connections; a host who drops must be able to return.

## Decision

Default 10, hard cap 50, minimum 2, set at create. The host counts but their seat is always reserved: guests are refused at `max - 1` connected guests. Enforced atomically in Redis at WebSocket connect; `join` reports `full` as a hint only.

## Consequences

Simultaneous connects cannot exceed the limit, and a full party never locks out its host.
