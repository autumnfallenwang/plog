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
2. **Silent truncation.** It stops after 100 pages per 24-hour window, with only a debug-level warning and exit 0. That happened 18 times. Results come oldest first, so the cut drops the newest events.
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

## Conclusion

Leave pctl as it is, and build a new, log-only, agent-first CLI ([ADR 0001](adr/0001-new-log-only-cli.md)) that fixes these traps from the start and adds summary-first commands over time.
