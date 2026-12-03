# 11. Reactions are not stored

- **Status:** accepted, 2026-12-04 (design decision D11)

## Context

A reaction belongs to its moment.

## Decision

Reactions are broadcast and counted for metrics, never stored or replayed. Allowed set: 👍 😂 😮 😢 ❤️ 🔥, in lobby or live.

## Consequences

Clients that were away miss them, by design.
