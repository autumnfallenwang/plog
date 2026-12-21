# 0002: TypeScript on Node 22+

- **Status:** accepted
- **Date:** 2026-12-21

## Context

pctl is Python. For the new tool we want the stack we use elsewhere (our home apps), easy installs on Linux, macOS and Windows, and single-file binaries for machines without a runtime.

## Decision

TypeScript (strict, ESM) on Node 22 or later (22.12 or later in practice: commander 15 needs it), with pnpm (pinned in `packageManager`), `commander` for commands, `tsup` to bundle, Vitest for tests, Biome for lint and format, `zod` for config and option validation, `jose` to sign the service-account JWT. Pure-JavaScript dependencies only in the core, so single binaries stay simple.

## Alternatives considered

- **Python** (pctl's stack): fine, but not our current house stack, and single binaries are clumsier.
- **Go or Rust**: best single binaries, but a different stack from the rest of our tools.
- **oclif** instead of commander: a plugin system we don't need.

## Consequences

- Same tooling and script names as our other repos.
- Native modules (for example DuckDB for a later `query`) must stay optional add-ons, outside the single binary.
