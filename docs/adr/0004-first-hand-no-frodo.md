# 0004: First-hand: no frodo-cli or frodo-lib

- **Status:** accepted
- **Date:** 2026-12-21

## Context

frodo-lib has log helpers (window splitting, a de-duplicating tail) and frodo-cli is installed on most of our machines. Depending on either would tie plog to their release cycle, their profile model, and their behaviour on busy sources.

## Decision

plog uses **no** frodo-cli or frodo-lib: no dependency, no calls to a `frodo` binary, no frodo connection profiles, no copied code. plog calls the PAIC REST APIs itself (`/monitoring/logs*`, the AM token endpoint) and keeps its own profiles. General practices seen in frodo's repo (help snapshots, recorded API responses in tests, a single release pipeline) are fine to follow.

## Alternatives considered

- **Build on frodo-lib's log functions.** Large dependency, its own profile model, and its rate-limit handling is only in pre-releases.
- **Shell out to frodo for tokens.** Adds a dependency on its install and its profile format.

## Consequences

- plog implements auth (log key headers, service-account JWT), windows, paging, pacing and tail de-duplication itself; tests cover each.
- CI fails if a `@rockcarver/*` package appears in `package.json` or the lockfile.
