# 5. No leave endpoint; disconnecting is leaving

- **Status:** accepted, 2026-12-04 (design decision D5)

## Context

FR-2 says guests can leave; the API list has no leave call.

## Decision

There is no leave endpoint. Disconnecting is leaving, and the participant limit counts users connected right now.

## Consequences

A guest who comes back later rejoins through the link like anyone else.
