# 10. Client resync and drift rules

- **Status:** accepted, 2026-12-04 (design decision D10)

## Context

Clients move the progress bar locally from the last snapshot.

## Decision

Resync every 60 s, on reconnect and when the tab regains focus. Seek when more than 1 s off the expected position. Time spent buffering is not drift: the check is skipped while the player waits for data.

## Consequences

Small drifts are tolerated; buffering never triggers seek loops.
