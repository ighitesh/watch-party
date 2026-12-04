# 18. Reactions are rate-limited per connection

- **Status:** accepted, 2026-12-04 (design decision D18)

## Context

One client could flood a party.

## Decision

Token bucket per connection: 5 tokens, refilled at 5/s. Excess gets `{type:'error', code:'rate_limited'}`, is not broadcast, and the socket stays open.

## Consequences

Bursts above 5/s from one person are dropped.
