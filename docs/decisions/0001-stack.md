# 1. Stack: TypeScript on Node 24, Fastify, ws, pg, ioredis

- **Status:** accepted, 2026-12-04 (design decision D1)

## Context

The brief asks for a working, production-style backend that runs locally; three approaches were weighed (spec §4).

## Decision

TypeScript on Node 24 (run directly via type stripping), Fastify for HTTP, `ws` for WebSockets, `pg`, `ioredis`, Vitest. One app with gateway and party service as separate modules, run as two instances.

## Consequences

One language from server to UI and a fast test loop. Splitting gateway and party service into separate services later is mechanical.
