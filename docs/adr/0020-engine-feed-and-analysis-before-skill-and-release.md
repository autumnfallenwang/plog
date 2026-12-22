# 0020: After search and tail: the log-engine feed and agent analysis, then the skill and the first release

- **Status:** accepted; changes the order and version labels of [ADR 0010](0010-small-v1-progressive-releases.md)
- **Date:** 2026-12-21

## Context

[ADR 0010](0010-small-v1-progressive-releases.md) put the skill and a v0.1 release right after `search` and `tail` (M6, M7), then v0.2 `stats` + `patterns`, v0.3 `trace` + `changes`, v0.4 `watch` + `incident`. With search and tail built and checked against live tenants (M4, M5), the priority is what goes beyond pctl: plog as a general-purpose source of PAIC logs for log engines (Elastic, Loki and anything a standard shipper feeds) and for agents (summaries instead of raw lines).

Two live findings shape the first step. tail misses 0.5–2% of events the tenant stores late ([research](../research/tail-late-events.md)), which a log engine shouldn't accept; and events were searchable within 60 s on a dev tenant (progress, 2026-12-21), so a feed built on search that stays a minute or two behind live and overlaps its windows can be complete.

The skill documents commands: written now, it would be rewritten with each one added after it.

## Decision

- **Order:** M6 the feed for log engines → M7 `stats` + `patterns` → M8 `trace` + `changes` → M9 `watch` + `incident` → M10 the skill → M11 the first release.
- **M6, the feed:** a complete, resumable stream of the original events for shippers (search-based, a trailing lag, overlapping windows, de-duplication, a state file to resume, file rotation, and events on stdout for shippers that read a pipe); the shipping configs in [shipping.md](../shipping.md) tested end to end with Filebeat into Elasticsearch, Grafana Alloy into Loki and the OpenTelemetry Collector; `plog ship <shipper>` prints them. plog still runs no backend and has no per-backend output ([ADR 0012](0012-no-log-backends-ship-with-standard-tools.md)).
- **Test targets only:** an Elasticsearch started in Docker for the tests and an existing Loki are used to prove the configs; they are not part of plog, and nothing in plog assumes one machine or one deployment.
- **Versions:** milestones carry no version numbers until the first release, which ships every command built by then plus the skill. ADR 0010's v0.2–v0.4 labels become milestone names.
- **How each milestone is built:** as since M3: pctl's code first where it has one (its `log changes` for M8, its ELK streamer for M6), a live check before the code, a side-by-side comparison with pctl, and the dev flow in [CLAUDE.md](../../CLAUDE.md).

## Alternatives considered

- **Keep ADR 0010's order** (skill and release next): a release earlier, but the skill would be rewritten four times, and the feed and analysis, the reason to move beyond pctl, would wait.
- **Agent analysis before the feed:** also reasonable; the feed goes first because it is smaller, fixes a measured gap, replaces pctl's ELK streamer, and gives the later milestones a full, local copy of the logs to test against.

## Consequences

- No release for a while: plog runs from source (`pnpm dev`, `pnpm link`).
- The plan, the later-features doc and the design's roadmap use milestone names instead of versions.
- CI still runs on pull requests and by hand; a run before each milestone is merged replaces the release-time run.
