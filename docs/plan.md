# Plan

What plog includes so far and next, the questions still open, and the milestones, in the order of [ADR 0020](adr/0020-engine-feed-and-analysis-before-skill-and-release.md). Progress against this plan is logged in [progress.md](progress.md).

**Updated:** 2026-12-25 (0.1.0 is out)

---

## Scope

### Built (M3–M5)

- **Profiles:** `conn add | list | show | validate | delete`, kept in `~/.plog/` ([ADR 0005](adr/0005-log-key-required-service-account-optional.md), [ADR 0006](adr/0006-conn-and-token-keep-pctl-format.md)).
- **Tokens:** `token get | decode | validate`, with `--scopes`.
- **Search:** explicit window, filters on the tenant, the original events to a file page by page, one JSON summary, honest truncation, exit codes ([ADR 0007](adr/0007-no-hidden-time-window.md), [ADR 0008](adr/0008-filter-on-the-tenant.md), [ADR 0009](adr/0009-output-contract.md)).
- **Tail:** live events to a file, de-duplicated, survives rate limits and network errors.
- **Help:** one spec per command, `-h` / `-hh` / `-hhh`, `--help --json`, help topics, errors that teach ([ADR 0014](adr/0014-help-system.md)); shared options, exit codes and plog's home folder ([ADR 0019](adr/0019-shared-options-exit-codes-home.md)); time input ([ADR 0018](adr/0018-time-input.md)).

### Built since, in this order (M6–M11)

1. **The feed for log engines (M6):** a complete, resumable stream of the original events for standard shippers, and shipping configs tested end to end with Elasticsearch and Loki ([shipping.md](shipping.md)). plog stays a general-purpose CLI: it runs no backend and has no per-backend output ([ADR 0012](adr/0012-no-log-backends-ship-with-standard-tools.md)).
2. **Agent analysis:** `stats` + `patterns` (M7), `trace` + `changes` (M8), `watch` + `incident` (M9) ([later-features.md](later-features.md)).
3. **The skill** (M10): `skills/plog/` and `skill install | uninstall | list | show` ([ADR 0013](adr/0013-official-agent-skill.md), [ADR 0026](adr/0026-skill-install-both-here-update-uninstall.md)), written once the commands it teaches exist.
4. **The first release** (M11): npm (`@autumnfallenwang/plog`, [ADR 0017](adr/0017-package-name.md)) and the GitHub release page with single programs, install scripts, the skill zip and checksums, from one pipeline ([ADR 0030](adr/0030-one-tag-to-npm-and-github.md), [ADR 0031](adr/0031-single-programs-with-bun.md)). It ships every command built by then. `0.1.0` came out on 2026-12-25.

### Next

Two runs that the tests before 0.1.0 didn't cover:

- `feed` through a real tenant restart: no tenant restarted during the 24-hour run.
- A day-long `feed` into Elasticsearch: the 24-hour run went into Loki; Elasticsearch had shorter ones.

New features come from [later-features.md](later-features.md), when real use needs them.

The full behaviour is in [design.md](design.md).

### Out (later)

`query`, `doctor`, time helpers ([later-features.md](later-features.md)); an MCP server ([ADR 0011](adr/0011-summary-first-cli-first-mcp-later.md)).

---

## Decisions

0001–0019 accepted 2026-12-21 (0001–0016 with the design, 0017–0019 in the review before M2); 0020 (the order after M5) accepted the same day; see the table in the [README](../README.md#decisions) and [adr/](adr/).

## Open questions

| # | Question | Decide by |
|---|---|---|
| Q2 | Codex's skill path. **Answered in M10** from its docs: `.agents/skills` in the project, `~/.agents/skills` in the home folder ([ADR 0026](adr/0026-skill-install-both-here-update-uninstall.md)) | done |
| Q3 | How to build the single programs. **Answered in M11:** Bun builds all five on one Linux machine; the whole test suite passes on its runtime, tokens are signed the same ([ADR 0031](adr/0031-single-programs-with-bun.md)) | M11 ✅ |
| Q4 | Can a service-account token with `fr:idc:monitoring:*` read logs, so one credential could do both? **Answered in M8: no.** The scope is refused for service accounts, and a token with the AM and IDM scopes gets a 401 from the log API | done |
| Q11 | How far behind live must the feed stay to be complete? **Answered in M6:** everything searchable within 45 s on a busy sandbox source and 60 s on a dev tenant; default lag 2 minutes, overlap 30 s ([ADR 0021](adr/0021-feed-complete-lagged-resumable.md)) | M6 ✅ |
| Q12 | The feed's name and shape. **Decided in M6:** a new command, `plog feed`, search-based, with a state file to resume and size-based rotation ([ADR 0021](adr/0021-feed-complete-lagged-resumable.md)) | M6 ✅ |
| Q13 | Do IDM events carry the AM transaction id (and in what form) when a journey calls IDM? **Answered in M8: yes**, with a suffix (`<id>/0/1`), so plog searches for the id's root; idm-core's lines only mention it in their text | done |
| Q14 | What ESV applies, restarts and promotions look like in environment-access: 24 h on two tenants held only reads. **Answered in M8** for ESV writes, restarts and direct configuration sessions over 29 days ([research](research/paic-log-api.md#seen-live-in-m8)); no promotion was made in that time, so those are named from their path only | done |
| Q9 | `plog` is also the name of ppp's log viewer (`/usr/bin/plog` on Arch, Debian and Ubuntu when `ppp` is installed). **Answered in M11:** the install script says when the other one comes first in `PATH`, and how to change that; `plog --version` is the check | M11 ✅ |
| Q10 | Company proxies. **Answered in M11:** the single programs follow `HTTPS_PROXY`; plog from npm turns on Node's own support (Node 24.14 and later), and says what to do on an older one ([ADR 0031](adr/0031-single-programs-with-bun.md)) | M11 ✅ |

Q1 (the npm name) was decided in [ADR 0017](adr/0017-package-name.md). Q5–Q8 were settled by M4's live check ([ADR 0008](adr/0008-filter-on-the-tenant.md#amendment-m4-2026-12-21), [progress](progress.md#2026-12-21)): the noise list (pctl's and frodo's plus 6 observed, used only with `--split-noise`) and `noise.json`'s format; every source is JSON except idm-core, and one `--level` filter covers both kinds; comma-joined sources work in one request; a split fragment is a text event from a JSON source, and milliseconds are accepted.

---

## Milestones

### M0: Needs and design ✅

Background, research, design, 16 decisions ([progress 2026-12-21](progress.md#2026-12-21)).

### M1: Repo and docs ✅

Public repo, MIT licence, docs moved in, ADRs, templates.

### M2: Scaffold ✅

`package.json` (pnpm pinned), TypeScript, tsup, Vitest, Biome, `tsconfig`, the command-spec and help framework (renders `-h` / `-hh` / `-hhh` / `--help --json`, `plog help <topic>`, errors that teach), the specs of every v0.1 command (their actions come in M3–M6), the `exit-codes` help topic, help snapshots and help lint, CI on Ubuntu, macOS and Windows (lint, typecheck, test), the no-secrets check, the "no `@rockcarver/*`" check, Dependabot.

Built and checked locally on Node 22.12 and 26; CI passed on Ubuntu, macOS and Windows with Node 22.12 and on Ubuntu with the current LTS ([progress](progress.md#2026-12-21)).

Help topics are written in the milestone that builds what they describe: `config` in M3; `sources`, `filters`, `time`, `output` and `rate-limits` in M4; `shipping` in M6; `presets` in M7; `agents` in M10.

### M3: conn and token ✅

Profiles in plog's home folder and environment-variable secrets ([ADR 0019](adr/0019-shared-options-exit-codes-home.md)), `--from-file` with pctl's YAML keys, `conn add` validation (log key → sources list; service account → token), `token get --scopes`, `decode`, `validate`; the `config` help topic. Tests against a fake tenant that answers in the response shapes a live tenant gave.

Built and tested locally on Node 22.12 and 26 (no CI run), and tried against a live sandbox tenant: every `conn` command, `token get`, a refused scope and a refused log key ([progress](progress.md#2026-12-21)).

### M4: search ✅

Built from pctl's search ([what was kept and fixed](research/pctl-log-code.md)), after a live check that answered Q5–Q8. Tested locally (Node 22.12 and 26, no CI run) and against a sandbox and a dev tenant, side by side with pctl ([progress](progress.md#2026-12-21)). The plan was: a live check that answers Q6–Q8; then: windows and time input ([ADR 0018](adr/0018-time-input.md): `--since`, `--from/--to`, 24-hour splitting, retention), tenant-side filters and the `--level` mapping, the source list cache, paging, pacing from rate-limit headers, the 60 s request timeout, page-by-page file output, the JSON summary with its warnings (`recent_window`, `field_filter_split`, `split_entries`, `retention`), truncation reporting, exit codes, noise list; the `sources`, `filters`, `time`, `output` and `rate-limits` help topics. Every pctl trap in [background.md](background.md#what-went-wrong-with-pctl-log) has a test. Tried by hand against a dev tenant.

### M5: tail ✅

Built from pctl's tail loop, tested locally and live with search. The plan was: one request per poll for all sources, paced within the rate limit; de-duplication, error survival, `--duration`, progress lines, the summary on exit; the masker (tokens, JWTs, emails, `Authorization` values, with tests; reused by the analysis commands) and `--echo`, masked by default.

### M6: the feed for log engines ✅

A complete, resumable stream of the original events, for any standard shipper into any log engine. Start from pctl's ELK streamer (`services/elk/`) for what an engine needed from it; plog drops its Docker and index management ([ADR 0012](adr/0012-no-log-backends-ship-with-standard-tools.md)).

- **Live check first** (Q11): the ingestion lag on busy sources and on more tenants; the requests a search-based feed spends on a busy source against `tail` (pages of 1,000 against tail's up to 15,000); event sizes against common line limits (Loki: 256 KB).
- **Build** (shape settled in Q12): search behind live by a set lag, overlapping windows, de-duplication, a state file so a restart neither loses nor repeats events, file rotation, and the events on stdout for shippers that read a pipe; the same filters as search. `plog ship filebeat|alloy|otel` prints tested configs; a `shipping` help topic.
- **Test targets, only for tests:** an Elasticsearch started in Docker (fed by Filebeat and by the OpenTelemetry Collector) and an existing Loki (fed by Grafana Alloy and by OTLP). Check that events arrive once, with timestamps, levels, sources and transaction ids mapped as [shipping.md](shipping.md) says, and survive a feed restart. shipping.md's sketches become tested configs.
- **Compared** with pctl's ELK streamer on the same window: completeness and duplicates. Tests against the fake tenant: lag, overlap, resume, rotation, rate-limit pacing.

Done ([progress](progress.md#2026-12-21), [ADR 0021](adr/0021-feed-complete-lagged-resumable.md)): `plog feed` and `plog ship`, the `shipping` help topic, [shipping.md](shipping.md) rewritten from the end-to-end tests. Tested locally (no CI run) and live.

### M7: stats and patterns ✅

The summary tier ([later-features.md](design.md#stats)): `stats` (counts by time bucket and fields, presets such as `logins`, anomalies) and `patterns` (message templates with counts, first and last seen, new against a baseline); both also on a saved file with `--in`, so a feed's or a search's file can be analysed without the API.

- **Live check first:** the fields each preset needs (logins: `AM-TREE-LOGIN-COMPLETED` and its `result`, seen live), and message variety: 2,390 am-core events in 24 h gave 411 crude templates, the top 10 only 36% of the events, so `patterns` needs a real template miner (the Drain approach Elastic and Loki use), not masking alone.
- **Compared** with Loki's own counting and patterns on the same events in the test Loki.

Done ([progress](progress.md#2026-12-22), [ADR 0023](adr/0023-stats-and-patterns-analyse-locally.md)): both commands, `--in`, four presets and `presets.yaml`, the `presets` help topic. `--fields` was dropped: `--group` and `jq` cover it. Tested locally (no CI run) and live.

### M8: trace and changes ✅

`trace <txid>` (one transaction across AM and IDM sources) and `changes` (config, ESV and restart changes in a window, with diffs, who and when). Start from pctl's `log changes` (`cli/log.py`, `services/log/change_service.py`).

- **Live check first** (Q13, Q14). Known already: a transaction is found with `/payload/transactionId co "<id>"` (`/payload co` matches only text payloads, so idm-core's lines need their own text match); idm-config events carry `before`, `after` and `changedFields`, so diffs are exact; am-config is empty outside dev.
- **Compared** with pctl's `log changes` on the same window.

Done ([progress](progress.md#2026-12-22), [ADR 0024](adr/0024-trace-and-changes.md), [what was kept from pctl](research/pctl-log-code.md#changes)): both commands, also with `--in`. Tested locally (no CI run) and live.

### M9: watch and incident ✅

`watch` (tail with a rolling summary and new-pattern lines), markers, `--until`, `--backfill` for tail's gap ([research](research/tail-late-events.md)), one tail with many readers, and `incident` (one report: outage window, changes and restarts before it, top errors, recovery).

Done ([progress](progress.md#2026-12-22), [ADR 0025](adr/0025-watch-and-incident.md)): `watch`, `mark` with `mark:` in every `--from` and `--to`, `--backfill` on tail and watch, following a running tail's file, and `incident`. Tested locally (no CI run) and live. Left for a real need: a line of metrics beside the logs, and a trace printed as its events arrive ([later-features.md](later-features.md#later-when-real-use-needs-them)).

### M10: skill ✅

`skills/plog/` (SKILL.md and references, most of them generated), `skill install | uninstall | list | show`, skill lint, install tests, the `agents` help topic; tried in Claude Code and Codex. It teaches every command built by then, and the rules found on the way (tail to watch, search after the lag for a complete record; filters on the tenant; the shared rate limit).

Done ([progress](progress.md#2026-12-22), [ADR 0026](adr/0026-skill-install-both-here-update-uninstall.md)): the skill starts from the question and points at the command that answers it; most of its references are generated from the help. Tried with Claude Code and Codex on a made-up outage. Left for M11: the skill inside the single binaries, and a try on a live tail.

### Before the release: a last look for gaps ✅

What an installed plog must not get wrong, found by reading the needs, the design and the CLI side by side ([progress](progress.md#2026-12-22)): split large events are joined for the analysis commands ([ADR 0027](adr/0027-join-split-entries-when-analysing.md)); output files are private and `plog-out/` ignores itself in git ([ADR 0028](adr/0028-output-files-are-private.md)); the skill is tried by both agents on a live sandbox; and, from that try, the baseline of `patterns` is a sample when it is too long to read ([ADR 0029](adr/0029-patterns-baseline-is-a-sample.md)).

### M11: first release ✅

`0.1.0` is on npm and on the release page since 2026-12-25 ([progress](progress.md#2026-12-25), [ADR 0030](adr/0030-one-tag-to-npm-and-github.md), [ADR 0031](adr/0031-single-programs-with-bun.md)):

- ✅ `release.yml`, the five single programs with the skill inside, install scripts, checksums, the 0.1.0 changelog; proxies and network errors that read the same in both.
- ✅ On GitHub: the `release` environment with a reviewer, and a rule that nobody can move or delete a `v*` tag.
- ✅ A rehearsal of the pipeline on Linux, macOS and Windows: the finished files install and run on all five systems ([progress](progress.md#2026-12-22)).
- ✅ `0.1.0-rc.1` to npm by hand, and npm told to trust `release.yml`.
- ✅ `0.1.0-rc.2` through the pipeline: on npm with its provenance, and on the release page, both installs tried.
- ✅ What the tests on real tenants found with rc.2, fixed ([progress](progress.md#2026-12-22)):
  - ✅ plain output, `--mask` as an option ([ADR 0032](adr/0032-plain-output-mask-is-an-option.md));
  - ✅ right results: the event repeated between two pages, `incident` around the outage ([ADR 0033](adr/0033-repeated-page-edges-and-reading-around-an-outage.md)), `trace`'s problems with an exception first;
  - ✅ input that misled: an option given twice, suggestions that didn't run, `mark:step-3` for "step 3";
  - ✅ `watch` in a storm of errors, what `tail` has from before its start, and the help texts that were wrong.
- ✅ `0.1.0-rc.4` through the pipeline, and the same tests again: all 68 pass (`rc.3` was never published: a test of ours failed on Windows).
- ✅ What 22 new tests with everyday questions found with rc.4, fixed ([progress](progress.md#2026-12-22), [ADR 0034](adr/0034-what-failed-without-an-error-line.md)): record changes and syncs in words, failed requests as problems, and two gaps in the help.
- ✅ `0.1.0-rc.5` through the pipeline, and the tests again: all 91 pass, the 8 that had failed included.
- ✅ A 24-hour `feed` on a dev tenant ([progress](progress.md#2026-12-25)): 1,395,849 events, none missing and none twice. Its two findings are fixed: progress while catching up, and Loki's line limit explained.
- ✅ Both installs tried on Linux from the published files: npm, also by a person who has used it since rc.1, and the single program with the install script.
- ✅ `v0.1.0` through the pipeline: npm's `latest` moved from rc.1 to 0.1.0, and both installs tried again from the published files.
