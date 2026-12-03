# 14. Two open movies served locally

- **Status:** accepted, 2026-12-04 (design decision D14)

## Context

The demo runs locally; the files are too big for git.

## Decision

Big Buck Bunny (CC BY 3.0) and Elephants Dream (CC BY 2.5) from archive.org, fetched by `scripts/download-movies.sh` into git-ignored `media/`, served with range requests. Durations measured once and pinned in the catalog.

## Consequences

The first setup needs a ~130 MB download.
