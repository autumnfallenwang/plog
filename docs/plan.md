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
- **Help:** one spec per command, `-h` / `-hh` / `-hhh`, `--help --json`, help topics, errors that teach ([ADR 0014](adr/0014-help-system.md)); shared options, exit codes and plog's home folder ([ADR 0019](adr/0019-shared-options-exit-codes-home.md)); time input ([ADR 0018](adr/0018-time-input.md)).
- **Release:** GitHub Release with per-OS archives, the npm `.tgz`, the skill zip, checksums and install scripts ([ADR 0015](adr/0015-distribution.md)); package `@autumnfallenwang/plog` ([ADR 0017](adr/0017-package-name.md)).

The full behaviour is in [design.md](design.md).

### Out (later)

`stats`, `patterns`, `trace`, `changes`, `watch`, `incident`, `query`, `ship`, `doctor` ([later-features.md](later-features.md)); publishing to npm; an MCP server ([ADR 0011](adr/0011-summary-first-cli-first-mcp-later.md)).

---

## Decisions

All accepted 2026-12-21 (0001–0016 with the design, 0017–0019 in the review before M2); see the table in the [README](../README.md#decisions) and [adr/](adr/).

## Open questions

| # | Question | Decide by |
|---|---|---|
| Q2 | Codex's project skill path: `.agents/skills` or `.codex/skills` (its docs disagree) | M6 |
| Q3 | Bun `--compile` vs per-OS runners for binaries (Bun builds all targets from one runner; check size, startup, and the WebCrypto key import `token` uses) | M7 |
| Q4 | Can a service-account token with `fr:idc:monitoring:*` read logs, so one credential could do both? (seen in Ping's own MCP server, not documented for service accounts) | before v0.3 |
| Q5 | Which loggers go in plog's own noise list (from observed noise, not inherited), and the format of `noise.json` | M4 |
| Q6 | Which sources carry JSON and which text payloads (is `am-core` JSON with `/payload/level`?); where the level sits in text lines; what `co` does on a JSON payload. Decides the `--level` filter per source | M4 live check |
| Q7 | Do comma-joined sources work on `/monitoring/logs`, and how does one request filter sources of both payload kinds? Otherwise one request per source, `covered` per source | M4 live check |
| Q9 | `plog` is also the name of ppp's log viewer (`/usr/bin/plog` from the `ppp` package on Arch; Debian and Ubuntu ship one too): which runs depends on PATH order. The install scripts must put ours first or say so, and the docs should give `plog --version` as the check | M7 |
| Q10 | Do the release binaries follow `HTTPS_PROXY`? Node's fetch doesn't unless `NODE_USE_ENV_PROXY=1`, and Node 22.12 never does (tested in the M3 review); pctl's httpx does by default | M7 |
| Q8 | What a split large entry looks like (to recognise fragments); must `beginTime`/`endTime` be sent without milliseconds? | M4 live check |

Q1 (the npm name) was decided in [ADR 0017](adr/0017-package-name.md).

---

## Milestones

### M0: Needs and design ✅

Background, research, design, 16 decisions ([progress 2026-12-21](progress.md#2026-12-21)).

### M1: Repo and docs ✅

Public repo, MIT licence, docs moved in, ADRs, templates.

### M2: Scaffold ✅

`package.json` (pnpm pinned), TypeScript, tsup, Vitest, Biome, `tsconfig`, the command-spec and help framework (renders `-h` / `-hh` / `-hhh` / `--help --json`, `plog help <topic>`, errors that teach), the specs of every v0.1 command (their actions come in M3–M6), the `exit-codes` help topic, help snapshots and help lint, CI on Ubuntu, macOS and Windows (lint, typecheck, test), the no-secrets check, the "no `@rockcarver/*`" check, Dependabot.

Built and checked locally on Node 22.12 and 26; CI passed on Ubuntu, macOS and Windows with Node 22.12 and on Ubuntu with the current LTS ([progress](progress.md#2026-12-21)).

Help topics are written in the milestone that builds what they describe: `config` in M3; `sources`, `filters`, `time`, `output` and `rate-limits` in M4; `agents` in M6.

### M3: conn and token ✅

Profiles in plog's home folder and environment-variable secrets ([ADR 0019](adr/0019-shared-options-exit-codes-home.md)), `--from-file` with pctl's YAML keys, `conn add` validation (log key → sources list; service account → token), `token get --scopes`, `decode`, `validate`; the `config` help topic. Tests against a fake tenant that answers in the response shapes a live tenant gave.

Built and tested locally on Node 22.12 and 26 (no CI run), and tried against a live sandbox tenant: every `conn` command, `token get`, a refused scope and a refused log key ([progress](progress.md#2026-12-21)).

### M4: search ⬜

First a live check against a dev tenant that answers Q6–Q8 and records the search fixtures (M3's live check already covered the source list, the token grant and the refusals). Then: windows and time input ([ADR 0018](adr/0018-time-input.md): `--since`, `--from/--to`, 24-hour splitting, retention), tenant-side filters and the `--level` mapping, the source list cache, paging, pacing from rate-limit headers, the 60 s request timeout, page-by-page file output, the JSON summary with its warnings (`recent_window`, `field_filter_split`, `split_entries`, `retention`), truncation reporting, exit codes, noise list; the `sources`, `filters`, `time`, `output` and `rate-limits` help topics. Every pctl trap in [background.md](background.md#what-went-wrong-with-pctl-log) has a test. Tried by hand against a dev tenant.

### M5: tail ⬜

One request per poll for all sources, paced within the rate limit; de-duplication, error survival, `--duration`, progress lines, the summary on exit; the masker (tokens, JWTs, emails, `Authorization` values, with tests; reused by `--mask` in v0.2) and `--echo`, masked by default.

### M6: skill ⬜

`skills/plog/` (SKILL.md and references, `commands.md` generated), `skill install | show`, skill lint, install tests, the `agents` help topic; tried in Claude Code and Codex.

### M7: release v0.1.0 ⬜

`release.yml`, binaries, install scripts, checksums, CHANGELOG; a first install from the release page on Linux, macOS and Windows.

### Later

v0.2 `stats` + `patterns`; v0.3 `trace` + `changes`; v0.4 `watch` + `incident` ([later-features.md](later-features.md)).
