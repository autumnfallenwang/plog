# Plan

What the first version of plog includes, the questions still open, and the milestones. Progress against this plan is logged in [progress.md](progress.md).

**Updated:** 2026-12-21

---

## First version (v0.1)

### In

- **Profiles:** `conn add | list | show | validate | delete`, kept in `~/.plog/` ([ADR 0005](adr/0005-log-key-required-service-account-optional.md), [ADR 0006](adr/0006-conn-and-token-keep-pctl-format.md)).
- **Tokens:** `token get | decode | validate`, with `--scopes`.
- **Search:** explicit window, filters on the tenant, events to a file page by page, one JSON summary, honest truncation, exit codes ([ADR 0007](adr/0007-no-hidden-time-window.md), [ADR 0008](adr/0008-filter-on-the-tenant.md), [ADR 0009](adr/0009-output-contract.md)).
- **Tail:** live events to a file, de-duplicated, survives rate limits and network errors.
- **Skill:** `skills/plog/` and `skill install | show` ([ADR 0013](adr/0013-official-agent-skill.md)).
- **Help:** one spec per command, `-h` / `-hh` / `-hhh`, `--help --json`, help topics, errors that teach ([ADR 0014](adr/0014-help-system.md)).
- **Release:** GitHub Release with per-OS archives, the npm `.tgz`, the skill zip, checksums and install scripts ([ADR 0015](adr/0015-distribution.md)).

The full behaviour is in [design.md](design.md).

### Out (later)

`stats`, `patterns`, `trace`, `changes`, `watch`, `incident`, `query`, `ship`, `doctor` ([later-features.md](later-features.md)); publishing to npm; an MCP server ([ADR 0011](adr/0011-summary-first-cli-first-mcp-later.md)).

---

## Decisions

All accepted 2026-12-21; see the table in the [README](../README.md#decisions) and [adr/](adr/).

## Open questions

| # | Question | Decide by |
|---|---|---|
| Q1 | npm scope (`@<user>/plog` or an npm organization) | before the npm step |
| Q2 | Codex's project skill path: `.agents/skills` or `.codex/skills` (its docs disagree) | M6 |
| Q3 | Bun `--compile` vs per-OS runners for binaries (Bun builds all targets from one runner; check size and startup) | M7 |
| Q4 | Can a service-account token with `fr:idc:monitoring:*` read logs, so one credential could do both? (seen in Ping's own MCP server, not documented for service accounts) | before v0.3 |
| Q5 | Which loggers go in plog's own noise list (from observed noise, not inherited) | M4 |

---

## Milestones

### M0: Needs and design ✅

Background, research, design, 16 decisions ([progress 2026-12-21](progress.md#2026-12-21)).

### M1: Repo and docs ✅

Public repo, MIT licence, docs moved in, ADRs, templates.

### M2: Scaffold ⬜

`package.json` (pnpm pinned), TypeScript, tsup, Vitest, Biome, `tsconfig`, the command-spec and help framework (renders `-h` / `-hh` / `-hhh` / `--help --json`), CI on Ubuntu, macOS and Windows (lint, typecheck, test), the no-secrets check, the "no `@rockcarver/*`" check, Dependabot.

### M3: conn and token ⬜

Profiles file and environment-variable secrets, `conn add` validation (log key → sources list; service account → token), `token get --scopes`, `decode`, `validate`. Tests with recorded responses.

### M4: search ⬜

Windows (`--since`, `--from/--to`, 24-hour splitting, retention), tenant-side filters and the `--level` mapping, paging, pacing from rate-limit headers, page-by-page file output, the JSON summary, truncation reporting, exit codes, noise list. Every pctl trap in [background.md](background.md#what-went-wrong-with-pctl-log) has a test. Tried by hand against a dev tenant.

### M5: tail ⬜

Polling within the rate limit, de-duplication, error survival, `--duration`, progress lines, `--echo`, the summary on exit.

### M6: skill ⬜

`skills/plog/` (SKILL.md and references, `commands.md` generated), `skill install | show`, skill lint, install tests; tried in Claude Code and Codex.

### M7: release v0.1.0 ⬜

`release.yml`, binaries, install scripts, checksums, CHANGELOG; a first install from the release page on Linux, macOS and Windows.

### Later

v0.2 `stats` + `patterns`; v0.3 `trace` + `changes`; v0.4 `watch` + `incident` ([later-features.md](later-features.md)).
