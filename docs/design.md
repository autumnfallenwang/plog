# Design

What plog is and how it behaves. Why it exists: [background.md](background.md). The decisions behind it: [adr/](adr/). Later features: [later-features.md](later-features.md). How it's built and released: [development.md](development.md).

**Updated:** 2026-12-22

## Purpose and scope

A new CLI for PingOne Advanced Identity Cloud (PAIC) logs, built for coding agents (Claude Code, Codex) first and people second. pctl stays as it is (legacy); plog shares no code paths or config with it.

In scope: connection profiles, service-account tokens, log search, live tail, an official agent skill shipped with every release, and (later releases) summaries, traces, config-change history, live watch, incident reports.
Out of scope: running log backends (ELK, Loki), journey testing, writing to tenants.

## Principles

1. **No silent defaults that change the answer.** Search needs an explicit window; the summary always shows the window actually used.
2. **Output contract.** Raw events go to files, each exactly as the tenant sent it, with nothing added, dropped or rewritten by default; stdout is one short JSON summary; progress goes to stderr; secrets never appear in output. The run's metadata lives only in that summary: plog adds none to the events, and a shipper adds per-event fields for a log engine ([shipping.md](shipping.md)).
3. **Say when results are partial.** `truncated`, the time span actually covered, and the reason, always in the summary.
4. **Exit 0 unless the command failed.** No matches and truncated results exit 0 (agent harnesses keep little of a failing command's output); `--strict` turns truncation into a failure.
5. **Filter on the tenant.** Level, query and transaction filters go into the API request, not applied after download.
6. **Respect the shared rate limit.** 60 requests/min per environment, shared with every other reader; pace by the rate-limit headers.
7. **Read-only.** plog never writes to a tenant.
8. **Small releases.** Each release is used in real work before the next.
9. **First-hand only.** No frodo-cli or frodo-lib: no dependency, no calls to a `frodo` binary, no frodo connection profiles, no copied code. plog calls the PAIC REST APIs itself (`/monitoring/logs*`, the AM token endpoint) and keeps its own profiles.
10. **The skill ships with the CLI.** An official agent skill lives in the same repo, carries the same version, and is updated in the same change as any command or option. It's tested like code.
11. **Help explains itself.** Anyone, person or agent, can learn a command fully from `--help` alone: what it does, every option, examples, output, exit codes, traps. Errors say what was wrong and show the fixed command.

## Configuration

plog keeps its files in its own folder, `~/.plog/` by default, separate from pctl. `PLOG_HOME` or `--home <dir>` moves it ([ADR 0019](adr/0019-shared-options-exit-codes-home.md)).

| File | What |
|---|---|
| `connections.json` (mode 600) | connection profiles |
| `noise.json` | optional: changes to the noise list `--split-noise` uses: `{"version": 1, "add": ["<logger>"], "remove": ["<logger>"]}` |
| `live/` | a note for each running `tail` and `watch` (profile, sources, file), renewed with every poll, so a second reader can be pointed to the first one's file |
| `cache/` | each profile's log source list (`sources-<name>.json`, written by `conn add` and `conn validate`), so a search doesn't spend a request on it |

One profile per environment; at least one credential type.

| Field | Needed for | Notes |
|---|---|---|
| `platform` | everything | tenant base URL |
| `log_api_key`, `log_api_secret` | `search`, `tail` | log API key from the admin console; read-only by nature |
| `sa_id`, `sa_jwk` | `token` | service account; kept for current `token` use and future features |
| `description` | – | free text |

Requests carry `User-Agent: plog/<version>`, so a tenant's own access logs can tell plog's requests from other readers'. plog goes through the proxy in `HTTPS_PROXY` (`NO_PROXY` names exceptions): the single programs always can, plog from npm on Node 24.14 or later, or with `NODE_USE_ENV_PROXY=1` on Node 22.21 or later. A request that fails while a proxy is set says which of these it was, and a certificate that isn't trusted points at `NODE_EXTRA_CA_CERTS` ([ADR 0031](adr/0031-single-programs-with-bun.md)).

Profile names use letters, digits, `-` and `_`. Secrets can also come from environment variables instead of the file: `PLOG_<NAME>_LOG_API_SECRET` and `PLOG_<NAME>_SA_JWK`, where `<NAME>` is the profile name in upper case with `-` turned into `_` (profile `my-dev` → `PLOG_MY_DEV_LOG_API_SECRET`). A variable that is set is used instead of the value in the file. `conn add` refuses a name whose variable form clashes with an existing profile (`a-b` and `a_b`). No command prints a stored secret, not even in part: `conn show` says only where each one comes from (the file or a variable).

## Plain output and `--mask`

What plog prints from events is plain: values as the tenant sent them ([ADR 0032](adr/0032-plain-output-mask-is-an-option.md)). `--mask`, on `stats`, `patterns`, `trace`, `changes`, `incident`, `watch` and `tail --echo`, hides in what is printed and in the reports a command writes:

- JWTs, and what follows `Bearer` or `Basic`;
- values of secret-looking fields (passwords, tokens, secrets, API keys, `Authorization`, `Cookie`), as fields, in JSON inside a message, and as `password=…`;
- cookies in a text: every value of `name=value; name=value`, and after the word cookie;
- email addresses.

It is a help, not a guarantee: a secret that looks like an ordinary word stays. The events files and `feed` are never masked. plog's own keys and tokens are never printed, with or without it.

## Commands

```
plog
├── conn     add | list | show | validate | delete
├── token    get | decode | validate
├── search   fetch matching log events → file + JSON summary
├── tail     live log stream → file (best effort, for watching)
├── feed     complete, resumable stream of the original events → files or stdout, for log engines (M6)
├── ship     print tested shipper configs: filebeat | alloy | otel (M6)
└── skill    install | uninstall | list | show   (the bundled agent skill)
```

`feed`, `ship`, `stats`, `patterns`, `trace`, `changes`, `watch`, `mark`, `incident` and `skill` are described below as well.

Shared options, on every command: `-v/--verbose` (more detail on stderr), `--home <dir>` (plog's folder), the help flags (`-h`, `-hh`, `-hhh`, `--help --json`) and `--version`. Everything else belongs to a command ([ADR 0019](adr/0019-shared-options-exit-codes-home.md)).

### conn

Same options as pctl `conn`, so muscle memory carries over.

```
plog conn add <name> --platform <url>
              [--log-api-key <id> --log-api-secret <secret>]
              [--sa-id <id> (--sa-jwk-file <path> | --sa-jwk <json>)]
              [--description <text>] [--from-file <yaml>] [--no-validate] [-v]
plog conn list [-v]
plog conn show <name> [-v]
plog conn validate <name> [-v]
plog conn delete <name> [--force] [-v]
```

- `add` validates by default: log key → `GET /monitoring/logs/sources`; service account → token grant. `--no-validate` skips it.
- `validate` reports each credential separately (log key: sources list; SA: granted scopes, expiry).
- Output: one JSON summary on stdout. `add` and `validate` give each credential's check a `status`: `ok` (with the log sources, or the granted scopes and expiry), `refused` (the tenant said no; exit 3), `failed` (no usable answer after retries; exit 4), `incomplete` (a secret or key that is neither saved nor set; exit 2), or `not checked` (`--no-validate`). When a check fails, `add` saves nothing. Both refresh the profile's source list in `cache/`.
- `--platform` is the tenant's base URL: https, no path. A trailing slash is dropped; anything else is refused with the fixed URL.
- A secret given by option or file is saved in the profile; one given only by its `PLOG_<NAME>_…` variable is not, so the variable must be set whenever plog uses the profile. When both are given, `add` warns that later commands will use the variable.
- Differences from pctl: pctl's `conn add -c <config>` is `--from-file` here, because `-c` means `--source` in the log commands. The service account is optional ([ADR 0005](adr/0005-log-key-required-service-account-optional.md)), and pctl's `--admin-username`/`--admin-password` are not carried over: plog never stores admin passwords.
- `--from-file` reads a YAML file with pctl's keys (`platform`, `sa_id`, `sa_jwk` or `sa_jwk_file`, `log_api_key`, `log_api_secret`, `description`), so a pctl connection file works unchanged; admin fields in it are ignored with a warning. Options given on the command line win over the file.
- `add` refuses a name that already exists (delete it first).
- `delete` asks for confirmation on a terminal. When stdin isn't a terminal (an agent, a script) it refuses and says to add `--force`, instead of waiting for an answer that never comes.

### token

As pctl `token`, plus `--scopes`.

```
plog token get <name> [--scopes "<scope> <scope> ..."] [-f token|bearer|json] [-v]
plog token decode <token>
plog token validate <token>
```

- plog signs the service-account JWT itself (RS256 with WebCrypto, which Node and Bun both have; valid 899 s, as pctl) and exchanges it at `<platform>/am/oauth2/access_token` with the JWT-bearer grant and `client_id=service-account` (no frodo). This POST is the only request plog makes that isn't a GET ([ADR 0003](adr/0003-read-only.md)); a test asserts it.
- Default scopes: `fr:am:* fr:idm:*` (pctl's). `--scopes` replaces them, for example `--scopes "fr:am:* fr:idm:* fr:idc:esv:read"`. The tenant enforces them (checked live in M3, see [progress](progress.md#2026-12-21)): an API refuses a token without its scope with 403 `insufficient_scope` and names the scope in `WWW-Authenticate` (AM: a bare 401).
- `-f json` includes the granted scopes and expiry, so a missing scope is visible at once: `access_token`, `token_type`, `scope`, `missing_scopes` (asked for, not granted, compared in any order since the tenant may reorder them; also a warning on stderr with any format), `expires_in`, `expires_at`.
- Output of `token get -f token` is the bare token on stdout (for piping into a header file), nothing else.
- `decode` and `validate` take the token as an argument, as `Bearer <token>`, or as `-` to read it from stdin (keeping it out of the process list). Signatures aren't checked. `validate` exits 0 and reports `valid` and `problems` (expired, no `exp`, not yet valid, unsigned); a token that isn't a JWT is a usage error (exit 2).
- A tenant may encrypt the access tokens it issues: the sandbox tenant of M3's live check gave the service account a JWE (five parts), which nobody but the tenant can read. So `token get` never relies on reading its token (scopes and expiry come from the grant's answer, in `-f json`), and `decode` and `validate` on a JWE say so and point at `token get -f json`. They are for JWTs from elsewhere, such as ID tokens.

### search

```
plog search <name> -c <source[,source]> (--from <ts> --to <ts> | --since <dur>)
            [-q '<_queryFilter>'] [--txid <id>] [--level error|warn|info|debug|all]
            [-o <dir>] [--max-events <n>] [--split-noise] [--strict] [-v]
```

- **Window** ([ADR 0018](adr/0018-time-input.md)): `--since 30m|2h|3d` (ending now) or both `--from` and `--to`. Exactly one form is required; giving both is an error, never a silent choice.
  - Times need a zone: `2026-12-16T11:05:00Z`, or an offset such as `2026-12-16T06:05:00-05:00`, converted to UTC. A time without a zone, or a date alone, is refused with the corrected command.
  - `--from` must be before `--to`; a `--to` more than a minute in the future is refused.
  - The summary shows the window in UTC; `-v` also prints it in local time on stderr.
  - Windows over 24 h are split into 24 h requests. Retention is 30 days; older parts are skipped and reported (the `retention` warning).
- **Sources:** `-c` takes one or more log sources (`am-core`, `idm-config`, `environment-access`, …). Unknown names are rejected using the tenant's own source list, cached per profile in `cache/` and fetched again only when a name isn't in it, so a search doesn't spend one of the shared requests on it. Several sources go in one request, comma-joined (checked live, plan Q7), so pages and `covered` span them all, oldest first.
- **Filters, all on the tenant:**
  - `-q` is passed as `_queryFilter` unchanged (paths must start with `/`; checked before sending).
  - `--txid` is passed as `transactionId`.
  - `--level` keeps that level and everything more severe (`warn` = warnings and errors), as in every log tool; `all`, the default, sends no level filter. It becomes one tenant-side filter that covers every source and any mix of them (plan Q6, Q7, checked live): `/payload/level eq "<word>"` (AM, IDM and WS JSON sources), `/payload/severity eq "<word>"` (environment-access, lower case; `eq` ignores case) and `/payload sw "<word>:"` (idm-core, the only text source: Java logging lines that start with the level; `sw` is case-sensitive, so lines that merely mention the word don't match). The words are pctl's: `error` = SEVERE, ERROR, FATAL; `warn` adds WARNING, WARN, CONFIG; `info` adds INFO, INFORMATION; `debug` adds DEBUG, FINE, FINER, FINEST. Lines without a level (idm-core's header and stack-trace lines) are left out unless `--level all`.
  - Nothing is filtered after download by default. `--split-noise` moves events whose JSON `logger` is on the noise list into `noise.jsonl` beside `events.jsonl` (never drops them) and the summary counts them. The list is pctl's and frodo's 97 AM debug loggers plus 6 seen flooding a debug-level tenant; text payloads are never noise; `noise.json` changes it ([research/pctl-log-code.md](research/pctl-log-code.md#noise-pctl-frodo-then-and-now)).
- **Output:** `<dir>/events.jsonl` (default `./plog-out/<name>-search-<UTC time>/`), one event per line, each the exact text the tenant sent (`payload`, `source`, `timestamp`, `type`; the tenant sends compact JSON, checked live), written page by page. The tenant starts each page with the last event of the one before (checked live at 24 page edges); that repeat is written once and counted in `repeats_skipped` ([ADR 0033](adr/0033-repeated-page-edges-and-reading-around-an-outage.md)). stdout:

  ```json
  {"command": "search", "conn": "<name>", "sources": ["am-core"],
   "window": {"from": "2026-12-16T11:05:00Z", "to": "2026-12-16T11:30:00Z"},
   "filters": {"query": "/payload/level eq \"ERROR\" or …", "txid": null, "level": "error", "split_noise": false},
   "events": 97, "repeats_skipped": 0, "noise": null, "pages": 1, "requests": 1, "rate_limit_waits": 0, "seconds": 2,
   "truncated": false, "covered": {"first": "2026-12-16T11:05:02Z", "last": "2026-12-16T11:29:51Z"},
   "warnings": [], "file": "plog-out/<name>-search-20261221T180000Z/events.jsonl"}
  ```
- **Warnings** (a `warnings` array in the summary, never silent):
  - `recent_window`: the window ends less than 3 minutes before now; events reach the API late (usually within a minute, sometimes only after 3), so its last minutes may be incomplete. The warning gives that span. It is expected on every `--since` search (they end now); the help and the skill say so, so an agent doesn't treat it as a failure.
  - `field_filter_split`: the filter uses a JSON field path (from `-q`, or `--level` on a JSON source). The tenant stores large JSON events as two text/plain entries, which a field filter can't match, so plog can't see or count what it missed; the warning shows the `… or /payload co "…"` form that catches both halves.
  - `text_filter_json`: the filter matches whole payloads as text (`/payload co "…"`) and every source searched holds JSON events, where that never matches (checked live, M6).
  - `split_entries`: fragments of split events did arrive; plog counts them, and the file keeps them as returned. A fragment is a `text/plain` event from a source other than idm-core, since every other source is JSON (plan Q8; the event type can't be filtered on the tenant: a 500). The analysis commands put the two halves together and count that in `joined`; there the warning is left for halves without a partner ([ADR 0027](adr/0027-join-split-entries-when-analysing.md)).
  - `retention`: part of the window is older than 30 days and was skipped.
- **Requests:** when the tenant says 10 or fewer requests are left (`X-RateLimit-Remaining`, a rolling minute), plog pauses 2 s, longer the fewer are left, so other readers keep a share ([ADR 0022](adr/0022-pacing-on-a-rolling-limit.md)); a 429 waits for the announced reset (`X-RateLimit-Reset`). Each request times out after 60 s (the tenant's own limit); 5xx and network errors are retried with backoff. A path without its leading `/` is refused before sending (the tenant answers it with a bare 500).
- **Limits:** `--max-events` caps the run (default: no cap; events always go to a file). When a cap or error stops the run early, `truncated` is `true` with `reason`, and `covered` shows the span actually fetched (results come oldest first).
- **Exit codes:** 0 done (including 0 events or truncated); 1 any other failure (for example the output can't be written); 2 usage error (bad options, unknown profile, a profile without the needed credential); 3 authentication error; 4 API error after retries; 5 truncated with `--strict`.

### tail

```
plog tail <name> -c <source[,source]> [-q '<_queryFilter>'] [--level ...]
          [-o <file.jsonl>] [--duration <dur>] [--split-noise] [--backfill] [--echo [--mask]] [-v]
```

- Polls `/monitoring/logs/tail` with all sources in one request every 5 s (pctl's interval, 12 requests a minute), with the same pacing as search; an event the endpoint sends twice, byte for byte, is written once and counted (`duplicates`); keeps going through 429s, 5xx and network errors, reports a stretch over a minute without a good poll (or a poll that came back with the 15,000-event maximum) in `gaps`, and gives up with exit 4 after 5 minutes of failures. `-q`, `--level` and `--split-noise` work as in search.
- Writes events to the file (default `./plog-out/<name>-tail-<UTC time>.jsonl`); stops after `--duration` or on Ctrl-C, then prints the JSON summary (events per source, duplicates dropped, errors, gaps).
- The tail endpoint can skip events: side by side with pctl's tail and checked against the stored log, plog's tail missed 2.1% and pctl's 0.5% of a busy 30 s (the same 55 events for both, around one moment; no tail returned an event the tenant hadn't stored). It also runs 20–40 s behind. Its first answer holds events from up to about 30 s before the start, but not all of them; the summary counts them (`before_start`), so nobody takes the file for a complete record of that time. So tail is for watching; a complete record is a search of the same span once late events have arrived (3 minutes), and `--backfill` does that when tail stops: it waits 3 minutes, searches the span again, and writes what tail didn't bring to `<out>.late.jsonl`, counted (`skipped` are those it passed over, the others were too recent). Other tools that poll by event time all have this gap ([research/tail-late-events.md](research/tail-late-events.md)).
- stdout is one thing at a time, so it can be parsed or piped: the JSON summary when tail stops, or with `--echo` the events as they arrive (one per line, as sent; masked with `--mask`, see [Plain output](#plain-output-and---mask)) and the summary on stderr. A progress line a minute (`12:01 am-core 1,204 | idm-core 23,580 | dup 312`) goes to stderr. The file always holds events exactly as sent.
- Events reach the API late (usually within a minute, sometimes only after 3): keep tailing 3 minutes after what you watch ends.
- Exit codes: 0 stopped by `--duration` or Ctrl-C; 1 other failure; 2 usage; 3 auth; 4 gave up after repeated API errors.

### feed

```
plog feed <name> -c <source[,source]> [-q '<_queryFilter>'] [--level ...]
          (-o <dir> | --stdout) [--from <ts>] [--lag 2m] [--overlap 30s] [--every 1m]
          [--max-rate 20] [--rotate 100MB] [--duration <dur>] [-v]
```

A complete copy of the tenant's events for a log engine ([ADR 0021](adr/0021-feed-complete-lagged-resumable.md)); `tail` stays the live, best-effort view.
- Every `--every` it searches `[cursor − overlap, now − lag]` with the tenant-side filters, writes each event not yet written (exactly as sent), and moves the cursor. The defaults come from the M6 live check: events were searchable within 45–60 s, so a 2-minute lag and a 30-second overlap leave a margin.
- Output: files under `-o <dir>` (`feed-<UTC time>.jsonl`, a new one past `--rotate`), or the events on stdout with `--stdout`. A state file (`<dir>/feed-state.json`, or `--state <file>` with `--stdout`) holds the cursor, where the first run started (the overlap never reaches further back), the sources and filter it belongs to, and fingerprints of the events in the overlap; it is saved after each write, so a restart continues where it stopped without losing or repeating events. A state file for other sources or filters is refused. Without a state file the feed starts at now − lag, or at `--from` (within the 30-day retention).
- At most `--max-rate` requests a minute (20 by default), on top of the pacing shared with search and tail. When the volume needs more, the feed falls behind and says by how much (a progress line a minute on stderr, also in the middle of a long read or a wait; `behind_max_seconds` in the summary); `--level` is the usual fix for busy sources such as `idm-core` (17,000–22,000 lines a minute on the tenants measured).
- Errors are survived for 5 minutes, then exit 4 with the state saved. The summary is printed when it stops (`--duration`, Ctrl-C): to stdout, or to stderr with `--stdout`.

### ship

`plog ship filebeat|alloy|otel [--path <glob>] [--env <name>]` prints a shipper config for the feed's files, tested end to end in M6 ([shipping.md](shipping.md)): Filebeat into Elasticsearch, Grafana Alloy into Loki, the OpenTelemetry Collector into either. Each maps text payloads apart from JSON ones (an Elasticsearch field can't be both an object and a string) and gives each event a fingerprint id, so an event shipped twice is stored once.

### stats

```
plog stats (<name> | --in <path>) (--preset <name> | -c <source[,source]>)
           (--since <dur> | --from <ts> --to <ts>) [--by <dur>] [--group <field,…>] [--top 10]
           [-q ...] [--txid ...] [--level ...] [-o <dir>] [--max-events N] [--mask] [--strict]
```

Counts events by time bucket and fields, and says what stands out ([ADR 0023](adr/0023-stats-and-patterns-analyse-locally.md)).
- **Input:** a profile (events are fetched as `search` does, into `<out>/events.jsonl`) or `--in` with a saved file or a folder of `.jsonl` files (no request; a window is then optional). With `--in`, plog applies the filters itself, with the tenant's rules; both gave the same counts for 25 filters, live.
- **Presets:** `logins` (journeys completed, by result), `idm-traffic`, `esv-writes`, `restarts`, and the user's own in `<home>/presets.yaml` (`plog help presets`). `-q` adds to a preset's filter; `-c` and `--group` replace its sources and fields.
- **Buckets** start on whole UTC units; without `--by` plog picks a length that gives at most 48. stdout shows the last 48 and the `--top` groups, the rest added up as `(other)`; `stats.json` has all.
- **`anomalies`:** `no_good_result` (no SUCCESSFUL for 10 minutes or more while others came, more in a row than the window's success rate explains), `spike`, `silence`.
- **`next`:** the `patterns` command around the first anomaly.

### patterns

```
plog patterns (<name> -c <source[,source]> | --in <path>) (--since <dur> | --from <ts> --to <ts>)
              [--baseline <dur or file>] [--exclude-logger <list>] [--top 10] [the options of stats]
```

Reduces messages to templates ([ADR 0023](adr/0023-stats-and-patterns-analyse-locally.md)): each with its count, source, level, logger, root cause, first and last time, and a transaction id to follow.
- Ids, numbers, hosts, times, addresses and tokens become placeholders (`<id>`, `<n>`), so messages that are alike count together; JSON in a message becomes its key names, and similar messages of one logger merge, the differing words shown as `<*>`. Two messages that name different exceptions never merge.
- An idm-core record (header, level line, causes: several events) counts as one message. Audit and access events have no message, so plog describes them (the journey and its result, the request and its status, the record and what was done to it, the mapping and what the sync did). Record changes count by operation and record type, syncs by mapping, action, situation and status; those never merge ([ADR 0034](adr/0034-what-failed-without-an-error-line.md)).
- `--baseline 1h` (the time just before the window) or a saved file marks the patterns it doesn't have as `new`; new ones too rare for the top list are in `also_new`. On a tenant at most 20,000 events are read for it (`--max-events` sets another limit), spread over the whole time when there are more; `vs_baseline.sampled` and the `baseline_sampled` warning say so ([ADR 0029](adr/0029-patterns-baseline-is-a-sample.md)).

### trace

```
plog trace (<name> | --in <path>) <txid> (--since <dur> | --from <ts> --to <ts>)
           [--exact] [-c <source[,source]>] [--top 40] [-o <dir>] [--max-events N] [--mask] [--strict]
```

One transaction across AM and IDM as a timeline ([ADR 0024](adr/0024-trace-and-changes.md)).
- It searches for the **root** of the id (`<id>/0/1` → `<id>`; `<uuid>-request-3` → `<uuid>`), which also finds what AM asked of IDM and the journey's other requests; `--exact` keeps to the id as given. Two searches run side by side: the JSON sources by `/payload/transactionId`, idm-core by text.
- `timeline`: steps, results, requests, warnings and errors on a line each, in order; quieter debug lines between them folded into counts. `timeline.txt` has a line for every event. Also `journeys` (how each ended) and `problems` (as patterns: those with an exception first, then answers with a 5xx and failed record changes and syncs, then the most frequent warnings and errors; `more_problems` counts the rest).
- `next`: `patterns` and `changes` around the transaction; after a 5xx from IDM first the idm-core search for that moment, since its exceptions carry no id ([ADR 0034](adr/0034-what-failed-without-an-error-line.md)).

### changes

```
plog changes (<name> | --in <path>) (--since <dur> | --from <ts> --to <ts>)
             [--type <list>] [--object <text>] [--by <text>] [--resolve] [--no-restarts]
             [--top 20] [-o <dir>] [--max-events N] [--mask] [--strict]
```

Who changed what, from am-config, idm-config and environment-access at once ([ADR 0024](adr/0024-trace-and-changes.md)).
- One entry per change: when, who, kind (`journey`, `script`, `connector`, `esv-variable`, `promotion` …), object, operation, changed fields, and for IDM a diff. A journey save, up to 45 events live, is one entry that names the nodes that differ.
- **Who** is the person: AM records journey saves as its internal user `dsameuser`, and plog finds the admin by the session. `--resolve` adds names for scripts and realm users with the service account.
- **Flags:** `no_change`, `full_replace`, `duplicate_entry`, `failed`.
- **Restarts:** each request (`POST /environment/startup`) with how long IDM and AM took to come up, and starts nobody asked for. This needs a second search in idm-core, one request for each day; `--no-restarts` leaves it out.
- Diffs show the values as they are; with `--mask`, secret-looking fields are hidden. An encrypted value is always `<encrypted>`: every save writes it anew.

### watch

```
plog watch (<name> | --in <path>) [--until '<condition>'] [--duration <dur>]
           [-c <source[,source]>] [-q '<_queryFilter>'] [--level error] [--every 1m]
           [--baseline 1h | --no-baseline] [--backfill] [-o <dir>] [--mask]
```

tail's loop with an analysis on top ([ADR 0025](adr/0025-watch-and-incident.md)): one line on stdout for each thing that happens, so an agent that wakes on each line wakes for a reason.
- **Asks only for what it reports:** logins, messages of `--level` and worse, IDM 5xx answers, config and environment writes, restarts. `-q` replaces that filter; `--level all` drops it. `events.jsonl` has what came, as sent.
- **Lines:** `NEW` (an error pattern not seen in the hour before, which is searched at the start; at most 5 a minute on stdout, those with an exception first, then one line that counts the others; `watch.txt` has all), `CHANGE`, `RESTART`, `LOGINS` (none successful for 10 minutes while others fail; working again), `GAP`, `LATE`, `SUM` every `--every` when something was counted, and `UNTIL` or `END` last. The JSON summary goes to stderr and to `watch.json`.
- **`--until`:** `restart ready`, `no <what> for <time>`, `<what>><n>[/<time>]`, `text "<words>"`, joined with `or`; anything else is a usage error. Exit 0 when met, 1 when the time is over first. With a `-q` of the user's own, the condition's events are let through too.
- **`--in`:** a finished file is played through by its own times; one that a running tail or watch still writes is followed, without a request to the tenant.
- A second tail or watch on a profile gets a warning that names the first one's file.

### mark

```
plog mark <label>
```

Notes the time under a name in `./plog-out/marks.jsonl` (`$PLOG_MARKS` moves it). Every `--from` and `--to` takes `mark:<label>`; the latest mark of a name counts, and `mark:step-3` finds "step 3" too. Events files never hold marks.

### incident

```
plog incident (<name> | --in <path>) (--since <dur> | --from <ts> --to <ts>)
              [--before 2h] [--top 30] [-o <dir>] [--max-events 20000] [--mask] [--strict]
```

One report of what happened ([ADR 0025](adr/0025-watch-and-incident.md)), read from `--before` before the window to its end.
- **`findings`:** stretches without a successful login (stats' rule), the last change before the first failure and before the recovery, error patterns that started around then, restarts, the most frequent error, IDM 5xx answers. Facts in order, never a cause; each with the command that shows its events (`see`).
- **`timeline`** on stdout, 30 lines: logins, restarts and changes first, instances that start one after another as one line, then new errors, those with an exception and the frequent ones first. The last line counts what is left out; `report.md` has up to 200 lines, and tables of logins and error patterns.
- **Errors are read around the outage** ([ADR 0033](adr/0033-repeated-page-edges-and-reading-around-an-outage.md)): the logins come first and say when it began. All errors from 5 minutes before the last good login to 10 minutes after the first failure are read, the rest of the window and the time before it as a sample spread over its time when there are too many (`--max-events` for each part). A finding says where it is a sample. A saved file is read whole.

### skill

```
plog skill install   [--for both|claude|codex] [-g] [--link] [--force]
plog skill uninstall [--for both|claude|codex] [-g] [--force]
plog skill list
plog skill show      [--path]
```

- `install` copies the skill bundled with this plog version to where the agents look ([ADR 0026](adr/0026-skill-install-both-here-update-uninstall.md)). By default for both agents, in the current folder:

  | | current folder (default) | `-g, --global` |
  |---|---|---|
  | Claude Code | `.claude/skills/plog/` | `~/.claude/skills/plog/` |
  | Codex | `.agents/skills/plog/` | `~/.agents/skills/plog/` |

  - **Already there:** an older plog skill is updated, the same one is left as it is. It stops before writing anything (exit 2) when the skill there comes from a newer plog or was edited (`--force` replaces it), or when the folder isn't plog's skill (never replaced).
  - **Warning:** when the home folder holds another version, a project install says so, because Claude Code prefers that one.
  - `--link` (with `--global`) links to the installed package's copy instead, so `npm i -g` upgrades the skill too.
- `uninstall` removes what `install` put there, and the folders it leaves empty in a project. Nothing there: exit 0, and it says where there is one, if the other place has it. An edited skill needs `--force`.
- `list` shows the four places, one line each: agent, scope, folder, version and status (`current`, `older`, `newer`, `edited`, `not_plog`, `absent`, `unreadable`), where a link leads, and the command that updates what is older.
- `show` prints `SKILL.md` (or, with `--path`, where the bundled copy is), so an agent without the skill installed can still read it.
- Each prints one JSON object: per agent the folder and what was done (`installed`, `updated`, `unchanged`, `linked`, `removed`, `absent`).
- Any plog command run with `-v` warns when an installed skill's version differs from the CLI's.

## Help system

One spec per command (description, options, examples, notes, output, exit codes, related commands) is the single source for `--help`, `--help --json`, `plog help <topic>`, the skill's `references/commands.md`, and the README command table. Nothing is written twice, so they can't drift.

### Help levels (frodo's `-h` / `-hh` / `-hhh`, with its gaps fixed)

frodo 4.18 splits help into three levels. Checked on `frodo esv apply`: `-h` 34 lines (command options only), `-hh` 61 lines (adds shared option groups: Authentication, Connection, Output, Runtime), `-hhh` 129 lines (adds environment variables, each with "overridden by `--option`"). What works: the command's own options aren't buried under ~40 shared ones, options are grouped, environment variables state their precedence, and a "Deployment: Cloud-only" line says where a command applies. What doesn't: `-hhh` promises "usage examples", but `esv apply`, `journey export`, `log fetch` and `conn save` have none, and the first level has no examples, output or exit codes.

plog keeps the same flags (familiar to anyone who uses frodo) and puts examples at the first level:

| Flag | Shows | Who it's for |
|---|---|---|
| `-h`, `--help` | everything about **this command**: usage, description, its own options, examples (3+), output, exit codes, notes, see also | the default; enough to use the command correctly |
| `-hh`, `--help-more` | `-h` plus the **shared options**, grouped: Config (`--home`), Runtime (`-v`), Help (`-h`/`-hh`/`-hhh`, `--json`, `--version`) | when changing defaults that apply to every command |
| `-hhh`, `--help-all` | `-hh` plus **environment variables** with their precedence (`PLOG_HOME` … "overridden by `--home`"; `PLOG_<NAME>_LOG_API_SECRET` … "used instead of the profile's value"), the full output field reference, and every example | complete reference, also what `--help --json` returns |

A command that needs only a log key, only a service account, or both says so on one line (like frodo's "Deployment:" line), for example `Needs: log API key`.

### `plog --help` (root)

- One line per command, grouped: **Setup** (`conn`, `token`, `skill`), **Logs** (`search`, `tail`, `watch`, `mark`, `feed`, `ship`), **Analysis** (`stats`, `patterns`, `trace`, `changes`, `incident`).
- **Start here:** the three commands a new user runs (`conn add`, `conn validate`, `search … --since 30m`).
- **Topics:** the `plog help <topic>` list. Version, config path, and where the skill is installed (if it is).

### `plog <command> -h` (the first level)

The command-level help, built from the command's spec. The real output of every command at every level is kept as snapshots in `test/cli/help-snapshots/` (this is `search.h1.txt`, shortened); a change to any of them shows up in review. Sections, in this order: title, `Needs:`, `Status:` (only while the command isn't built), USAGE, DESCRIPTION, ARGUMENTS, OPTIONS, EXAMPLES, OUTPUT, EXIT CODES, NOTES, SEE ALSO, and a pointer to the other levels.

```
plog search: fetch matching log events to a file and print a JSON summary
Needs: log API key
Status: not built yet (milestone M4)

USAGE
  plog search <conn> -c <source[,source]> (--from <ts> --to <ts> | --since <dur>) [-q <filter>]
    [--txid <id>] [--level <name>] [-o <dir>] [--max-events <n>] [--split-noise] [--strict]

DESCRIPTION
  …

ARGUMENTS
  <conn>  Connection profile with a log API key (see: plog conn list). [required]

OPTIONS
  -c, --source <list>    Log sources, comma-separated (see: plog help sources). Checked against the
                         tenant's own list. [required]
      --since <dur>      Window ending now: 30m, 2h, 3d (units s, m, h, d; at most 30d). [required:
                         one of --since or --from with --to]
      --level <name>     Keep this level and the more severe ones: warn keeps warnings and errors.
                         Values: error | warn | info | debug | all. [default: all] [filtered on the
                         tenant]
  …                       (every option: meaning, type, values, default, required, filtered on the tenant)

EXAMPLES
  # Errors in am-core in the last 30 minutes
  plog search prod -c am-core --level error --since 30m
  # One transaction across AM and IDM
  plog search prod -c am-access,am-core,idm-access --txid 00-abc… --since 2h
  …

OUTPUT
  stdout:  one JSON summary: window, sources, filters, events, truncated, covered, warnings, file
           (see: plog help output)
  files:   <out>/events.jsonl, one event per line as returned, written as pages arrive

EXIT CODES
  0  done (also when 0 events or truncated)
  1  other failure, for example the output can't be written
  2  usage: bad options, unknown profile or source, no log key in the profile
  3  the tenant refused the log key
  4  API error after retries (events so far are in the file)
  5  truncated, with --strict

NOTES
  - There is no default window: give --since, or --from with --to. Times need a zone (Z or an
    offset).
  - Events reach the API late: usually within a minute, sometimes only after 3. So a window
    ending now may be incomplete: every --since search carries a recent_window warning. That is
    expected.
  …

SEE ALSO
  plog tail, plog help filters, plog help sources, plog help time, plog help output

More: plog search -hh (shared options), -hhh (everything), --help --json
```

- At least three examples per command, covering the common cases and one trap. Examples use generic names (`prod`, `00-abc…`), never real tenants.
- `--help --json` prints the whole spec (all three levels) as JSON: options with types, allowed values, defaults; environment variables; examples; exit codes. For agents and for generating docs.

### `plog help <topic>`

| Topic | What it explains |
|---|---|
| `sources` | every log source, what it holds, JSON or text payload, typical noise; the live list via `conn validate` |
| `filters` | `_queryFilter` syntax that works on PAIC logs: operators, leading `/`, case-insensitive `co`, text vs JSON payloads, split large entries, examples per source |
| `time` | `--since`, `--from/--to`, UTC, 24 h splitting, 30-day retention, how late events arrive |
| `output` | the JSON summary fields one by one, file layout, plain output and `--mask` |
| `exit-codes` | each code, when it happens, what to do |
| `rate-limits` | 60 requests/min per environment shared by all readers, pacing, why to run one tail |
| `config` | profile file, fields, environment-variable secrets, log key vs service account |
| `agents` | how agents should use plog (the skill's core workflow), and `plog skill install` |

### Errors that teach

Every error has three parts: what went wrong, why, and the corrected command. For example:

```
error: search needs a time window.
  plog never assumes one, so a search can't silently cover the wrong period.
  try:  plog search prod -c am-core --since 30m
        plog search prod -c am-core --from 2026-12-16T11:00:00Z --to 2026-12-16T12:00:00Z
```

Planned messages include:
- a time without a zone, or a date alone (with both times of the window written in UTC; a suggested window always runs: it starts before it ends, and not in the future);
- both `--since` and `--from/--to`, or only one of `--from`/`--to`;
- an option given twice, which would silently drop the first one (with the lists joined: `-c a -c b` → `-c a,b`);
- an unknown profile (with `plog conn list`);
- an unknown source (with the tenant's list and a "did you mean");
- a filter path without its leading `/` (with the fixed filter);
- `--level` on an unknown payload shape;
- a missing log key or service account (which `conn add` options to use);
- an auth failure (with `plog conn validate <conn>`);
- rate-limited (with how long plog waited);
- a truncated result under `--strict` (with the covered span and how to narrow).

## Agent skill

The skill follows the Agent Skills format (a folder with `SKILL.md`: YAML front matter with `name` and `description`, then instructions; extra files loaded only when needed). Lesson from pctl and the frodo skill: a skill kept in a separate repo went stale (one documented a version we had already replaced, one taught the `--from/--to` mistake). So this one lives in the plog repo, is versioned with it, and is checked by tests.

```
skills/plog/
├── SKILL.md              # written by hand, 150 lines at most: which command answers which question, the rules
└── references/
    ├── recipes.md        # written by hand: an outage, a live test, one request, what changed, a saved file
    ├── commands.md       # generated from the command specs
    ├── filters.md        # generated from the help topics sources and filters
    └── paic-facts.md     # generated from the help topics time, rate-limits and output
```

`pnpm build` writes the generated files, and the version and digest in `SKILL.md`'s front matter (`scripts/gen-skill.ts`). Each fact has one source: the help and the skill can't disagree.

`SKILL.md`:
1. **When to use:** any question about what happened in a PAIC tenant, before guessing from code.
2. **Check it's the right plog:** Linux's `ppp` package has another program of that name.
3. **Start from the question:** what happened → `incident`; what changed → `changes`; one request → `trace`; new errors → `patterns`; how many, since when → `stats`; tell me when → `watch --until`; anything else → `search`, then the same commands on the file with `--in`.
4. **Read the summary first:** `truncated`, `covered`, `warnings`, before concluding "nothing happened".
5. **Rules:** never print raw events (they hold tokens and personal data); filter on the tenant; share the 60 requests a minute; one watch or tail per environment; events arrive late (usually within a minute, sometimes only after 3); plog reads only.
6. **Pointers** to the reference files.

Tests: every command line in the skill parses with the real CLI; every command and option it names exists; the generated files and the digest are current; no tenant names, emails or keys. Before a release it is tried by hand in Claude Code and Codex, logged in progress.md.

## Roadmap

The order is [plan.md](plan.md#milestones)'s ([ADR 0020](adr/0020-engine-feed-and-analysis-before-skill-and-release.md)):

| Milestone | Adds | Why then |
|---|---|---|
| M3–M5 (built) | `conn`, `token`, `search`, `tail` | correct, agent-safe basics |
| M6 | the feed for log engines: a complete, resumable stream of the original events for standard shippers; shipping configs tested end to end; `plog ship` | log engines need every event, and tail misses some ([research](research/tail-late-events.md)) |
| M7 (built) | `stats` (counts by time bucket × fields), `patterns` (message templates); both also on a saved file with `--in <file>` | the summary-first tier: answers without dumping raw events into the conversation |
| M8 (built) | `trace <txid>` (one transaction across AM and IDM sources), `changes` (config, ESV and restart changes in a window, with diffs) | the "what failed / what changed and who" questions |
| M9 (built) | `watch` (tail + rolling summary + new-pattern lines + `--until <condition>`), markers, `--backfill`, `incident` | live troubleshooting and one-command investigations |
| M10 | the official skill | written once the commands it teaches exist |
| M11 | the first release | ships every command built by then |
| later | `query` (SQL over saved files, DuckDB), `doctor` | when real use needs them |

## Open questions

Tracked in [plan.md](plan.md#open-questions).
