# Later features (M6 and after)

**Updated:** 2026-12-22

What comes after `search` and `tail` ([design.md](design.md)), in the order of [plan.md](plan.md#milestones) ([ADR 0020](adr/0020-engine-feed-and-analysis-before-skill-and-release.md)): first the feed for log engines (M6, [shipping.md](shipping.md)), then the analysis commands below. Each milestone is used in real work before the next one starts. Commands and options here are proposals; their final form is decided when they are built.

## The summary-first tier

`search` fetches events. The later commands analyze them, so an agent gets a short answer instead of thousands of raw lines ([ADR 0011](adr/0011-summary-first-cli-first-mcp-later.md)). This is standard in log tools; PAIC's log API only filters and pages, so plog does the analysis itself, on the filtered events it fetched or on a saved file.

| Level | Question | plog | Same idea elsewhere |
|---|---|---|---|
| Search | "Give me the matching events" | `search` (v1) | every tool |
| Aggregate | "How many, per hour, by result?" | `stats` | Splunk `stats`/`timechart`, ES\|QL `STATS`, Loki `count_over_time`, CloudWatch Insights `stats … by bin()` |
| Cluster | "Which kinds of errors, how many of each?" | `patterns` | Splunk `cluster`, Elastic log pattern analysis, Loki Patterns, CloudWatch `pattern`, Datadog Log Patterns |
| Correlate | "What happened to this one request across AM and IDM?" | `trace` | Splunk `transaction`, trace views in Datadog, Elastic, Grafana |
| Compare | "What changed in config and ESVs, and who?" | `changes` | audit views; diffs are rare in log tools |
| Playbook | "Run the usual investigation" | `incident` | Datadog Watchdog/Bits AI, AWS `analyze_log_group`, New Relic `analyze_entity_logs`, Elastic `get_logs` |

What no general tool knows, and why this belongs in plog: journey success or failure, full replaces of IDM config objects, ESV applies that restart the tenant, IDM restart loops, account ids matched to ESV "last changed by".

Rules for every command (same as v1, [ADR 0009](adr/0009-output-contract.md)):
1. All raw events go to a file.
2. stdout is a short JSON summary: counts, time span covered, `truncated`, anomalies, masked samples.
3. `next`: the commands an investigator would usually run next, with the window filled in.

Every analysis command also takes `--in <file>`, to analyze a saved file without calling the API ("fetch once, analyze many"; the 60 requests a minute are shared).

## Stats and patterns (M7): built

`plog stats` and `plog patterns`: see [design.md](design.md#stats) and [ADR 0023](adr/0023-stats-and-patterns-analyse-locally.md).

## Trace and changes (M8): built

`plog trace` and `plog changes`: see [design.md](design.md#trace) and [ADR 0024](adr/0024-trace-and-changes.md).

## Watch and incident (M9): built

`plog watch`, `plog mark`, `plog incident` and `--backfill`: see [design.md](design.md#watch) and [ADR 0025](adr/0025-watch-and-incident.md).

## Later, when real use needs them

- A status line next to `watch`'s: AM and IDM health and the `/monitoring/prometheus/am|idm` metrics the log key can read. The need seen so far, a restart loop that logs alone hid, is covered by `RESTART` lines and `restart ready`.
- Follow one request live: take the transaction id a test just used and print its trace as events arrive. `plog trace` takes about 1.5 s once they are there.
- `plog query "<SQL>" <file>`: SQL over saved JSONL with embedded DuckDB (no server). A native module, so an optional add-on rather than part of the single binary.
- For people who want to browse a saved or live file: document [lnav](https://lnav.org/) (filters, histograms, follows a growing file) as the local viewer, instead of running ELK.
- Names for tenant admins in `changes`: they show as ids, because a service account may not read them (403). An ESV's `lastChangedBy` may name the person behind a change made at the same time; a name found that way would have to be marked as inferred.
- Clearing out old runs: nothing removes them from `plog-out/`, and a busy day of analysis can leave hundreds of megabytes.
- `plog doctor`: auth works, quota left, clock skew, version, skill version.
- Time helpers: `--around <ts> --span 30m`.
- A thin, read-only MCP server over the same core, only if a user without a shell appears ([ADR 0011](adr/0011-summary-first-cli-first-mcp-later.md)).
