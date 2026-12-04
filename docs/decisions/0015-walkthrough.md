# 15. Walkthrough shows party full with limit 3 and drives playback from /docs

- **Status:** accepted, 2026-12-04 (design decision D15)

## Context

The demo must show every API live and the limit without ten browsers.

## Decision

The walkthrough creates a party with limit 3 (default stays 10) and keeps the host page open while play, pause and seek are sent from `/docs`.

## Consequences

Each API call visibly moves both players.
