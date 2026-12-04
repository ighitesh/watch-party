# 8. Host drop pauses the party until the host presses play

- **Status:** accepted, 2026-12-04 (design decision D8)

## Context

NFR-4: if the host leaves or drops, the video pauses for everyone and continues from the same point.

## Decision

When the host's live connection closes or times out (and was not replaced), the server saves the snapshot as PAUSED at the computed position, version + 1, and broadcasts it. It stays paused until the host presses play. A host refresh pauses immediately (C9).

## Consequences

Safer than auto-resume while the host's player is still loading; costs a click.
