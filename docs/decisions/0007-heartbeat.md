# 7. Heartbeat: ping every 5 s, disconnect after 15 s

- **Status:** accepted, 2026-12-04 (design decision D7)

## Context

A network failure can leave a connection half open, so a clean close is not enough to detect a drop.

## Decision

The server sends protocol ping frames every 5 s; 15 s without a pong terminates the socket and is handled like a close.

## Consequences

A silent host is detected within about 15-20 s.
