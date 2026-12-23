# 0023: `stats` and `patterns`: fetch once, analyse locally, answer in one screen

- **Status:** accepted; output is plain, and masked only with `--mask`, since [ADR 0032](0032-plain-output-mask-is-an-option.md)
- **Date:** 2026-12-22

## Context

An agent asking "how many logins failed, per hour?" or "which kinds of errors are these?" shouldn't read thousands of raw lines ([ADR 0011](0011-summary-first-cli-first-mcp-later.md)). The PAIC log API filters and pages; it can't count or group, so plog does that itself. The 60 requests a minute are shared, so events once fetched should be usable again without asking the tenant.

The M7 live check (sandbox, dev and staging tenants, aggregates only) settled what the commands can count on:

- `AM-LOGIN-COMPLETED` isn't "a login": over 98% of them are machine logins (service accounts, agents). A person's journey ends in `AM-TREE-LOGIN-COMPLETED`, with `result` SUCCESSFUL or FAILED and the journey in `entries/info/treeName`.
- idm-access is over 97% scheduled tasks; the REST calls are the few with an `http` part.
- An idm-core record is several text events: a header line that names the logger, the level line, then `Caused by:` lines. am-core keeps the exception in its own field. Access and audit events have no message.
- am-core's 2,390 events in a day gave 411 templates by masking ids and numbers alone, so patterns need a real template miner.

## Decision

- **`plog stats`** counts events by time bucket and by fields, and flags what stands out. **`plog patterns`** reduces messages to templates with counts, first and last seen and a sample transaction id, and marks the ones a baseline didn't have.
- **Two inputs, the same options:** a profile (events are fetched like `search` does, with the filters on the tenant, into `<out>/events.jsonl`), or `--in <file or folder>` (a file from search, tail or feed; no request is made). With `--in`, `-c`, `-q`, `--txid`, `--level` and the window are applied by plog with the tenant's semantics, checked against the tenant live.
- **Answers on stdout, everything in files:** a JSON summary that fits a screen (the largest groups, at most 48 buckets, the top patterns, `anomalies`, and `next`: the commands to run next with the window filled in), the full table in `stats.json` or `patterns.json`, the raw events in `events.jsonl`.
- **Fields** are named as in filters without `/payload/` (`result`, `response/status`, `entries/info/treeName`); `source`, `level` and `logger` work for every source, whatever its shape.
- **Anomalies are plain rules, and each says why:** a stretch without a good result while bad ones kept coming, longer than the window's own success rate explains; a bucket far above both its group's median and its other busy buckets; buckets without events where there usually are some. No model. The first, simpler rules (a multiple of the median) reported 10 "spikes" in 6 hours of ordinary bursty traffic on a dev tenant, so both now compare a series with its own bursts.
- **Presets** (`logins`, `idm-traffic`, `esv-writes`, `restarts`) carry the PAIC knowledge above; `<home>/presets.yaml` adds more or replaces one.
- **The miner is Drain** (the approach Loki and Elastic use), written here: ids, numbers, hosts, addresses and tokens are masked first; messages are grouped by source, level and logger; similar messages of the same length merge, and the words that differ become `<*>`.
- **Whatever is printed is masked** as in `tail --echo`; `--no-mask` turns it off. The files keep the events as sent.

## Alternatives considered

- **A drain library:** the npm ports are unmaintained or pull in more packages; the algorithm is short.
- **DuckDB over the saved file:** strong for free-form questions, but a native module ([ADR 0002](0002-typescript-on-node.md)); it stays a later, optional add-on.
- **Statistical anomaly detection:** hard to explain to the reader, and most windows are too short for it.
- **A `--fields` option** (planned in the design): `stats --group` and the files with `jq` cover it.

## Consequences

- plog has its own reading of `_queryFilter`; it must keep matching the tenant's (tests, and a live comparison).
- A wide window on a busy unfiltered source still takes many requests: a progress line a minute says how far it got, and `--max-events` caps it.
