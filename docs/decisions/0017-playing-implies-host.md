# 17. Playing implies the host is present

- **Status:** accepted, 2026-12-04 (design decision D17)

## Context

Starting or playing from the API explorer without a host socket would leave a party playing with no host to drop.

## Decision

`start` and every `playback` action return 409 `host_not_connected` unless the host has a live connection. The check runs inside the playback row lock, so a concurrent host drop cannot leave the party playing.

## Consequences

Calling start/playback from `/docs` needs the host's page open in another tab.
