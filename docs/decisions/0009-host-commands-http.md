# 9. Host commands travel by HTTP

- **Status:** accepted, 2026-12-04 (design decision D9)

## Context

The HLD draws commands through the gateway; the API list has `POST /playback`. Both end in the party service.

## Decision

Play, pause and seek use `POST /parties/{id}/playback`.

## Consequences

Every command is callable from the API explorer and gets a normal HTTP status.
