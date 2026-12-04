# 16. Instance crash: the surviving instance takes over

- **Status:** accepted, 2026-12-04 (design decision D16)

## Context

If an instance dies, its presence entries never get a close event: seats leak and a host on it never "drops".

## Decision

Each instance renews a 15 s lease every 5 s. Every instance sweeps for expired leases, releases the dead instance's entries, and pauses the party if the host was on it. A restarted instance clears its own leftovers before accepting connections.

## Consequences

A crash pauses the party within about 20 s; guests on the surviving instance stay connected.
