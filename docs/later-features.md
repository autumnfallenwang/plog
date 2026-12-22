# Later features (M6 and after)

**Updated:** 2026-12-21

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

## Stats and patterns (M7)

- `plog stats <conn> (--preset <name> | -c … [-q …]) --from … --to … --by 1h --group <field,…>`: counts by time bucket and fields; flags anomalies (for example an hour with failures and no successes).
- `plog patterns <conn> -c … --level error …`: messages reduced to templates (numbers, ids, emails, tokens masked), with counts, first and last seen, a sample transaction id, and new-vs-baseline when a baseline window is given.
- Presets for PAIC knowledge, kept in YAML so users can add their own: `logins` (journey results), `idm-traffic`, `restarts`, `esv-writes`.
- `--fields` to keep only the fields that matter, `--mask` on by default for anything printed.

Example (numbers from a real investigation, names changed):

```
$ plog stats dev --preset logins --from 2026-12-15T05:00Z --to 2026-12-18T05:00Z --by 1h --group result
{
  "events": 2418, "file": "plog-out/dev-stats-…/events.jsonl", "truncated": false,
  "buckets": {"2026-12-16T10": {"SUCCESSFUL": 60, "FAILED": 21},
              "2026-12-16T11": {"SUCCESSFUL": 7,  "FAILED": 47},
              "2026-12-16T12": {"SUCCESSFUL": 0,  "FAILED": 24},
              "2026-12-16T13": {"SUCCESSFUL": 0,  "FAILED": 8},
              "2026-12-16T14": {"SUCCESSFUL": 63, "FAILED": 28}, "...": "67 more hours in the file"},
  "anomalies": ["2026-12-16 11:12:12 → 14:06:56: no SUCCESSFUL for 2h55m"],
  "next": ["plog patterns dev -c am-core --level error --from 2026-12-16T11:05Z --to 2026-12-16T11:30Z",
           "plog changes dev --from 2026-12-15T00:00Z --to 2026-12-16T11:15Z"]
}
```

```
$ plog patterns dev -c am-core --level error --exclude-logger 'scripts.*' --from 2026-12-16T11:05Z --to 2026-12-16T11:30Z
{
  "events": 97, "patterns": 5, "file": "plog-out/dev-patterns-…/events.jsonl",
  "top": [
    {"count": 14, "logger": "ThreadPoolScriptEvaluator", "template": "Script '<name>' terminated with exception: java.net.ConnectException: Connection refused",
     "first": "11:15:36", "sample_txid": "00-5aeb…"},
    {"count": 3, "logger": "AuthTreeExecutor", "template": "Node processing failed: NullPointerException … Tree$Link.destinationNodeId()",
     "first": "11:14:38", "sample_txid": "00-9352…"}
  ],
  "vs_baseline": "10:40–11:05: 4 events, 1 pattern → 'Connection refused' and the NPE are new",
  "next": ["plog trace dev 00-9352…"]
}
```

## Trace and changes (M8)

- `plog trace <conn> <txid>`: one ordered timeline across `am-access`, `am-authentication`, `am-core`, `idm-access`, `idm-core`.
- `plog changes <conn> --from … --to …`: every change in the window across `am-config`, `idm-config` and `environment-access` (ESV writes, restarts, promotions), sorted by time. Each entry: who, when, operation, changed fields, and a computed diff (secrets masked); flags full replaces and duplicates. Optional filters: `--type`, `--object`. On staging and production, `environment-access` is the main source: config there changes only by promotion.
- `--resolve-users`: ids → names where the account may look them up (ESV "last changed by" matched by time, marked as inferred), using the optional service account ([ADR 0005](adr/0005-log-key-required-service-account-optional.md)).
- Restart timeline: ESV writes and `POST /environment/startup` from `environment-access`, AM and IDM starts and stops from the core logs, counts per hour.

```
$ plog trace dev 00-9352…
{
  "sources": ["am-access", "am-authentication", "am-core", "idm-access"], "events": 31, "file": "plog-out/dev-trace-…/events.jsonl",
  "timeline": [
    "11:14:38.101 am-auth  MainLogin  Script:GetUserDetails → Success",
    "11:14:38.152 am-auth  ReadClaims  ClaimsSwitch → B",
    "11:14:38.153 am-core  ERROR AuthTreeExecutor  NullPointerException (outcome 'B' has no link)",
    "11:14:38.160 am-auth  MainLogin  FAILED"
  ]
}
```

```
$ plog changes dev --from 2026-12-15T00:00Z --to 2026-12-16T12:00Z
{
  "changes": 41, "file": "plog-out/dev-changes-…/changes.json",
  "items": [
    {"at": "2026-12-15T06:45:39Z", "by": "<admin-a>", "src": "idm-config", "op": "UPDATE", "object": "repo.ds",
     "diff": {"paths": 681, "removed_keys": ["ldapConnectionFactories", "security", "commands", "queries", "…"], "kept": ["resourceMapping"]},
     "flag": "FULL REPLACE: 7 of 8 top-level keys removed"},
    {"at": "2026-12-15T07:55:51Z", "by": "<admin-b>", "op": "PATCH", "object": "authentication",
     "diff": {"added": "/rsFilter/staticUserMapping/13"}, "flag": "duplicate of entry 12"},
    {"at": "2026-12-16T11:04:58Z", "by": "<admin-b>", "src": "environment-access", "op": "ESV apply (restart)", "esvs": 2}
  ]
}
```

## Watch and incident (M9)

| Need (from real use) | Feature |
|---|---|
| Nobody, person or agent, can read ~27,000 lines a minute | `plog watch`: tails to a file, prints a rolling summary every N seconds and one line per **new** error pattern. Works with agent monitors that wake on each printed line. |
| "Did test step 3 cause this?" | Markers: `plog mark "<label>"` writes a marker into the stream; analysis commands accept `--between-marks a b`. A test fixture can tail during each test and attach the log summary to failures. |
| "Tell me when the restart finishes / a login fails" | `--until 'pattern'`, `--until 'FAILED>5/min'`, `--until 'no SUCCESSFUL for 10m'`, `--until 'restart ready'`; exits 0 with the reason and the file. |
| Several agents and scripts polling the shared 60 requests a minute | One tail, many readers: one `tail`/`watch` per environment writes the file (a lock file names it); others read the file. |
| Tail misses events (1–3 min lag, slow polls, re-sends): measured in M5, 0.5–2% of a busy 30 s for pctl's tail and plog's ([research](research/tail-late-events.md)) | `--backfill` on exit: after the lag, re-search the session window and add the events tail missed (to a separate file, counted), the overlap fix polling tools use. Waits for M9 because of its cost on busy unfiltered sources; for log engines, M6's feed is the complete stream. |
| Logs alone hid an IDM restart loop | A status line next to the logs: restart status, AM/IDM health, the `/monitoring/prometheus/am|idm` metrics the log key can read. |
| Follow a request live | When a test sends a request, take its transaction id and print its trace as events arrive. |

`plog incident <conn> --from … --to …`: one report combining the outage window (journey results), changes and restarts before it, top errors during it, AM/IDM traffic, and the recovery point. A Markdown report plus the raw files; the JSON summary lists the key findings and `next`.

```
$ plog watch dev -c am-authentication,am-core,idm-core --every 60s -o live.jsonl --until 'no SUCCESSFUL for 10m'
11:13 logins OK 2 / FAILED 23 | am-core errors 41 (+2 NEW patterns) | idm restarts 1
11:13 NEW  am-core  "Script '<name>' … ConnectException: Connection refused"  ×14  txid 00-5aeb…
11:14 NEW  am-core  "Node processing failed: NullPointerException … destinationNodeId()" ×3
11:23 UNTIL met: no SUCCESSFUL login for 10m (last 11:12:12) → exit 0, file live.jsonl (412k events)
```

In the real case behind these numbers, this would have flagged the outage within about 10 minutes; it ran three hours and was reconstructed afterwards.

## Later, when real use needs them

- `plog query "<SQL>" <file>`: SQL over saved JSONL with embedded DuckDB (no server). A native module, so an optional add-on rather than part of the single binary.
- For people who want to browse a saved or live file: document [lnav](https://lnav.org/) (filters, histograms, follows a growing file) as the local viewer, instead of running ELK.
- Re-join split large JSON entries (see `split_entries` in [design.md](design.md#search)).
- `plog doctor`: auth works, quota left, clock skew, version, skill version.
- Time helpers: `--around <ts> --span 30m`.
- A thin, read-only MCP server over the same core, only if a user without a shell appears ([ADR 0011](adr/0011-summary-first-cli-first-mcp-later.md)).
