# 13. Metrics as shared Redis counters

- **Status:** accepted, 2026-12-04 (design decision D13)

## Context

Success must be measurable, and two instances must agree.

## Decision

Counters in a Redis hash (parties created and started, joins, reactions, playback commands, host disconnects) plus live active connections, at `GET /metrics`.

## Consequences

Simple totals, no time series.
