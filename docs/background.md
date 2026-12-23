# Background: why plog exists

**Updated:** 2026-12-21

plog replaces the log part of [pctl](https://github.com/autumnfallenwang/pctl), our earlier PAIC tool, for agent-based development and troubleshooting. This page keeps the evidence behind that decision. Environment, journey and account names are left out on purpose.

## How we used logs before plog

From our coding-agent sessions over about two months (Oct–Dec 2026):

| Tool | Uses |
|---|---|
| `pctl log search` | 137 |
| `frodo log fetch` | 68 |
| raw log API calls | 3 |
| pctl's local ELK (Elasticsearch queries) | 3 |
| `pctl log changes` | 6 |

pctl was the agents' main log tool. It already did the tedious parts well: log keys read from a profile, 24-hour request windows, paging cookies, retrying on HTTP 429, a noise filter, and JSONL written to a file.

## What went wrong with pctl log

Found by reading pctl's code and our session history:

1. **Wrong time window.** `--days` defaults to 1 and overrides `--from/--to`, so every `--from/--to` search really covered "the last 24 hours". 77 of our 137 searches used `--from/--to`, and pctl's own agent skill taught that pattern. Some past "nothing in the logs" conclusions may be wrong.
2. **Silent truncation.** It stops after 100 pages per 24-hour window, with only a warning line on stderr (nothing in the saved results) and exit 0. That happened 18 times. Results come oldest first, so the cut drops the newest events.
3. **Level numbers off by one.** The help says `-l 1` is ERROR; the code maps it to WARNING and worse.
4. **Filters after download.** The level filter runs on the client after every line is downloaded. For 30 minutes of a busy debug source (about 27,000 lines a minute), errors only took 96 s and came back truncated; the same question as a server-side `_queryFilter` took **2 s and was complete**.
5. **Nothing saved on a kill.** Results are written only at the end. 103 of 137 searches were wrapped in `timeout` (up to 25 minutes); when one was killed, nothing was saved.
6. **No live tail to a file.** Live tests polled `log search` in loops (13 times), re-downloading windows and using up the shared rate limit. pctl's ELK streamer had no de-duplication and stopped for good on its first error.
7. **Change history too narrow.** `log changes` needed a type and a name, didn't cover `authentication` or ESV writes and restarts, and kept only the "after" state (no diff).

## What an investigation needed

A real case: a dev tenant where every journey login failed for about three hours. Finding out what happened, who triggered it and how it recovered took about an hour and some 20 hand-written queries with three tools (pctl, frodo, the raw API). The useful steps were:

- login success and failure per hour, by journey, to find the outage window;
- error messages grouped into templates, before vs during;
- one failed login followed by transaction id across AM and IDM;
- all config and ESV changes in the days before, with before/after diffs (a full replace of an IDM config object had removed most of its settings);
- restarts detected from the logs (IDM restarted every few minutes for hours) and matched to the ESV applies before them;
- account ids matched to names through ESV "last changed by" metadata.

None of those steps is a single command in any of the three tools; each became a small script. They shape plog's later releases ([later-features.md](later-features.md)).

## What we compared

- **frodo** (4.18): `log fetch` downloads every line and filters on the client at one request per second, so a 30-minute errors-only search on a busy source didn't finish in 5 minutes; its output spreads each event over several lines. `frodo debug journey` is a good live, interactive view for a person, but no help to an agent or after the fact. The MCP server's `searchEvents` splits long windows and filters on the tenant, but every event passes through the model.
- **The raw API**: fastest and most flexible, but each investigation re-implements auth, 24-hour windows, paging and rate limits.
- **MCP vs CLI**: in our own pilot comparing REST, frodo CLI and frodo MCP on the same tasks, all passed and MCP took about twice the time and cost. Published comparisons agree that output shape matters more than the protocol ([research/cli-vs-mcp.md](research/cli-vs-mcp.md), [research/agent-log-tools.md](research/agent-log-tools.md)).
- **The PAIC log API** itself ([research/paic-log-api.md](research/paic-log-api.md)): 24-hour windows, 1,000 events a page, 60 requests a minute per environment shared by every reader, events 1–3 minutes late, results oldest first, a tail endpoint that re-sends batches, and since late 2025 an `environment-access` source that records ESV writes, restarts and promotions.

## Where each finding went

Every issue we planned to fix in pctl, and every log-API behaviour we found, has an answer in plog:

| Finding | plog's answer | When |
|---|---|---|
| `--days` silently overrides `--from/--to` | window required, no default; summary shows the window used ([ADR 0007](adr/0007-no-hidden-time-window.md)) | v0.1 (M4) |
| Silent stop at 100 pages per window | `truncated` + `reason` + `covered` in every summary; `--strict` ([ADR 0009](adr/0009-output-contract.md)) | v0.1 (M4) |
| `-l` numbers off by one | named levels `--level error\|warn\|info\|debug\|all` ([design](design.md#search)) | v0.1 (M4) |
| Level filter after download | filters on the tenant, by payload type ([ADR 0008](adr/0008-filter-on-the-tenant.md)) | v0.1 (M4) |
| Results lost when a search is killed | events written page by page ([ADR 0009](adr/0009-output-contract.md)) | v0.1 (M4) |
| No machine-readable result | one JSON summary on stdout, exit codes ([ADR 0009](adr/0009-output-contract.md)) | v0.1 (M4) |
| `--from/--to` took dates and times without a zone; no `--since` | `--since`; a zone is required, offsets converted; the summary shows UTC, `-v` adds local time ([ADR 0018](adr/0018-time-input.md)); `--around/--span` later | v0.1 (M4) / later |
| Polling `search` in loops for live tests | `plog tail` to a file ([design](design.md#tail)) | v0.1 (M5) |
| ELK tail: stops on first error, no de-duplication, no 429 handling | `tail` de-duplicates, survives 429s and network errors | v0.1 (M5) |
| Bursting until 429 | pacing from `X-RateLimit-*` headers ([design](design.md#search)) | v0.1 (M4) |
| `-c` silently defaults to `idm-config` | `-c` required, checked against the tenant's source list (cached per profile) | v0.1 (M4) |
| Noise list copied from another tool, always on, dropping events | off by default; `--split-noise` moves (never drops) pctl's and frodo's list plus loggers observed flooding a debug tenant into `noise.jsonl`, counted; `noise.json` edits it ([ADR 0008](adr/0008-filter-on-the-tenant.md), [research](research/pctl-log-code.md)) | v0.1 (M4) |
| `--txid` also re-checked after download on `payload.transactionId`, dropping events that keep the id elsewhere | sent to the tenant only | v0.1 (M4) |
| A time with an offset (`-05:00`) broken by an appended `.000Z`; a time without a zone taken as UTC | a zone required, offsets converted ([ADR 0018](adr/0018-time-input.md)) | v0.1 (M4) |
| Only a 429 retried, with fixed waits; any other error lost the whole search | waits for the announced reset; 5xx and network errors retried; what was written is kept | v0.1 (M4) |
| Events re-built and re-serialised (fields reordered, non-ASCII escaped); the default output wrapped them in metadata on stdout | each event's exact text in a file; metadata only in the stdout summary ([ADR 0009](adr/0009-output-contract.md)) | v0.1 (M4) |
| Case-insensitive `co` matched every logger name (a query pulled 430,000 events) | `plog help filters`; examples per source ([ADR 0014](adr/0014-help-system.md)) | v0.1 |
| Token scopes hard-coded (no ESV access) | `token get --scopes`, `-f json` shows granted scopes ([ADR 0006](adr/0006-conn-and-token-keep-pctl-format.md)) | v0.1 (M3) |
| `token get -f json` gives no expiry time and doesn't say which scopes were left out | `expires_at` and `missing_scopes` (compared in any order: the tenant reorders them), plus a warning on stderr | v0.1 (M3) |
| `conn validate` checks only the service account, and checks nothing once a profile is marked validated | `conn validate` checks every credential, every time: the log key with the source list, the service account with a token | v0.1 (M3) |
| `conn show -v` prints the first 100 characters of the private key | `conn show` says where each secret comes from and prints none of it; a test runs every command with `-v` and looks for secrets | v0.1 (M3) |
| A `connections.json` that can't be read is taken as empty, and the next save writes only the new profile: every other profile is lost | a damaged file is refused (exit 1), never read as empty or overwritten | v0.1 (M3) |
| Its YAML loader turns unquoted values into numbers or booleans (a key id `0012345` loses its zeros) | pctl's YAML read as text only | v0.1 (M3) |
| A source list answer without `result` counts as success with 0 sources | an error that names the host and the platform URL to check | v0.1 (M3) |
| A profile is saved before its check and removed if the check fails | saved only after every check passes | v0.1 (M3) |
| The ELK streamer: a tail loop (missed 1.86% of a busy 68 s and 2.64% of another 64 s, live), no document ids (100 events indexed twice in those 64 s: its timed flush and its full-batch flush share one buffer), a failed bulk batch dropped, Elasticsearch and Kibana run in Docker by pctl | `plog feed` misses none and repeats none (live: 0 of 18,693 and 0 of 16,894), resumes from a state file; `plog ship` prints tested configs for the shipper and engine you run; an event shipped twice to Elasticsearch is stored once ([shipping.md](shipping.md)) | M6 |
| `token decode` and `validate` fail on the tenant's encrypted access tokens with "Invalid payload padding" (exit 1) | they name the encrypted token (JWE), exit 2, and point at `token get -f json` | v0.1 (M3) |
| The agent skill taught the wrong-window pattern; skills went stale in a separate repo | skill in this repo, versioned, linted against the CLI ([ADR 0013](adr/0013-official-agent-skill.md)) | M10 |
| Installed tool and skill versions drifted | `plog skill install` updates the installed copy; `-v` warns when it differs ([design](design.md#skill)) | M10 |
| Few tests (none for windows, levels, truncation) | each finding above gets a test ([development](development.md#tests)) | M2–M6 |
| Personal data and tokens in printed output | events only in files, private to their owner; short output; `--mask` hides tokens, cookies and emails in it ([ADR 0032](adr/0032-plain-output-mask-is-an-option.md)) | v0.1, M7 |
| Raw lines too many for a model | `stats`, `patterns` ([design](design.md#stats)): 20,000 idm-core events (two minutes) become 10 patterns, live | M7 |
| One request across AM and IDM needs several searches | `-c` takes a list (v0.1); `plog trace <conn> <txid>` ([design](design.md#trace)) | v0.1 / M8 |
| `log changes` needs a name, misses `authentication` and ESVs, no diff | `plog changes` over a window, every kind at once, with diffs and full-replace flags ([design](design.md#changes)) | M8 |
| Logs show ids, not names | `changes --resolve` names scripts and realm users with the optional service account; tenants don't let it read their admins | M8 |
| Restarts and ESV applies drive outages | `changes` lists each restart, who asked, when IDM and AM came up, and starts nobody asked for | M8 |
| An investigation took an hour and 20 queries | `plog incident`: findings, timeline and a report in one run ([design](design.md#incident)) | M9 |
| Live tests: no summary, no "tell me when", several pollers, missed events, no way to follow one request | `plog watch` with `--until`, `plog mark`, following a running tail's file, `--backfill` ([design](design.md#watch)); a status line and a live trace wait for a real need | M9 |
| Results come oldest first | `covered` shows the span fetched; truncation drops the newest, and the summary says so | v0.1 |
| Events arrive 1–3 minutes late | `recent_window` warning; `tail` notes it; `--backfill` adds what tail didn't bring | v0.1 / M9 |
| Tail first call covers 15 s, then re-sends batches | `tail` de-duplication | v0.1 |
| Large JSON events stored as two text entries | the file keeps both; the analysis commands join them ([ADR 0027](adr/0027-join-split-entries-when-analysing.md)); `split_entries` warns about halves left over | built |
| Filter path without `/` → opaque 500; window over 24 h → opaque 400 | filters checked before sending; windows split automatically | v0.1 |
| Requests time out on the tenant after 60 s | each request times out at 60 s and is retried with backoff | v0.1 (M4) |
| Large JSON events missed by field filters | `field_filter_split` warning with the `or /payload co` form | v0.1 (M4) |
| 60 requests a minute shared by every reader | pacing; a second tail is pointed to the first one's file, and `watch --in` follows it | v0.1 / M9 |
| New `environment-access`, `iga-api`, `jas`, `ws-*` sources | searchable now (live source list); used by `changes` | v0.1 / M8 |
| ELK stack heavy and unused by agents | no backend in plog; [shipping.md](shipping.md) | done (docs) |
| People still want to browse logs | `lnav` documented as the local viewer ([later features](later-features.md#later-when-real-use-needs-them)) | later |
| Journey testing hard to troubleshoot | out of scope; `trace` covers failed journeys afterwards | M8 |
| Ping's remote MCP returns raw events only | CLI first, summary-first; MCP later only if needed ([ADR 0011](adr/0011-summary-first-cli-first-mcp-later.md)) | – |

## Conclusion

Leave pctl as it is, and build a new, log-only, agent-first CLI ([ADR 0001](adr/0001-new-log-only-cli.md)) that fixes these traps from the start and adds summary-first commands over time.
