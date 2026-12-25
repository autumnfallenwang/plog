# 0021: `plog feed`: a complete, lagged, resumable stream for log engines

- **Status:** accepted; the size of events corrected on 2026-12-25
- **Date:** 2026-12-21

## Context

M6 ([ADR 0020](0020-engine-feed-and-analysis-before-skill-and-release.md)) gives log engines a stream of PAIC events through standard shippers ([ADR 0012](0012-no-log-backends-ship-with-standard-tools.md)). `tail` can't be that stream: its endpoint skips events stored late, 0.5–2% of a busy 30 s ([research](../research/tail-late-events.md)), and an engine should hold every event. pctl's ELK streamer used the same tail loop, sent no document ids (re-sent events indexed twice) and dropped a batch on a bulk error.

The M6 live check (progress, 2026-12-21) measured what a stream built on search costs and how far behind live it must stay:
- everything was searchable 45 s later on a busy sandbox source (8% of the newest 15 s at first) and within 60 s on a dev tenant;
- most sources are light (1–120 events a minute), but `idm-everything` (`idm-core`'s text lines) ran at 17,000–22,000 a minute on the sandbox and dev tenants and 429 on staging. Searched completely, that is 20+ pages of 1,000 a minute, while other readers already used about half of the shared 60 requests a minute;
- events were at most 7.6 KB in that check. **Corrected on 2026-12-25:** a few are much larger. A whole day on a dev tenant had one of 273 KB, over Loki's default limit of 256 KB a line, and Loki refused it ([shipping.md](../shipping.md#what-each-engine-needs)). The feed's files hold it.

Polling log tools that need completeness stay behind now and overlap their windows ([research](../research/tail-late-events.md#how-other-tools-handle-it)).

## Decision

A new command, `plog feed`, next to `tail`:
- **Search, behind live:** every `--every` (1 minute) it reads `[cursor − overlap, now − lag]` with the same tenant-side filters as search (`-q`, `--level`), lag 2 minutes and overlap 30 seconds by default, writes each event not already written, and moves the cursor. The overlap never reaches back past where the first run started.
- **Original events only:** each line is the event exactly as the tenant sent it ([ADR 0009](0009-output-contract.md)), into files under `-o <dir>` that rotate by size, or on stdout with `--stdout` for shippers that read a pipe. Run metadata goes in the summary when it stops, and progress lines go to stderr.
- **Resumable:** a state file (the cursor, where the first run started, the source and filter it belongs to, and fingerprints of the events in the overlap) is saved after each write. A restart continues from the cursor, neither losing nor repeating events; a state file for other sources or filters is refused. A first run starts at now − lag, or at `--from` to backfill (inside the 30-day retention).
- **A good neighbour:** at most `--max-rate` requests a minute (20 by default) on top of plog's pacing; when that or the volume makes the feed fall behind, it says so (how far behind, on stderr and in the summary) and keeps going. The help points busy sources such as `idm-core` at `--level`.
- **Errors:** survived for 5 minutes, then exit 4 with the state saved, like tail.
- `plog ship filebeat|alloy|otel` prints shipper configs tested end to end against Elasticsearch and Loki ([shipping.md](../shipping.md)); they map text payloads apart from JSON ones (an Elasticsearch field can't be both an object and a string) and give each event a fingerprint id, so an event shipped twice is stored once.

## Alternatives considered

- **`tail --complete` or `tail --backfill`:** one command with two contracts (live but lossy, complete but delayed) is harder to reason about; the backfill stays for tail itself in M9.
- **tail plus a search reconciliation:** finding what tail missed means reading everything again, so it costs what a search-based feed costs, with two code paths.
- **No overlap, only lag:** cheaper on busy sources, but one late straggler is lost silently; the overlap costs a re-read of 30 s a minute.
- **plog writing to Elasticsearch or Loki itself:** excluded by [ADR 0012](0012-no-log-backends-ship-with-standard-tools.md).

## Consequences

- A complete copy of a busy source costs requests; the feed is honest about it and `--level` is the usual answer.
- Elasticsearch, Loki and the shippers are used in tests only; plog doesn't depend on any of them.
