# pctl's log code, and what plog kept (M4, M5)

plog's `search` and `tail` start from pctl's log code (pctl 0.6.4, [github.com/autumnfallenwang/pctl](https://github.com/autumnfallenwang/pctl)), read in full on 2026-12-21: `cli/log.py`, `services/conn/log_service.py`, `core/conn/paic_api.py`, `core/conn/log_models.py`, `services/elk/log_streamer.py`. Each behaviour is kept, fixed (a known or newly found bug, or a decision in our docs), or dropped. Facts marked *live* were checked against a sandbox and a dev tenant the same day ([progress](../progress.md#2026-12-21)).

## search

| pctl | plog | Why |
|---|---|---|
| `GET /monitoring/logs` with `source`, `beginTime`, `endTime`, `transactionId`, `_queryFilter`, `_pageSize`, `_pagedResultsCookie` | **kept** | the API |
| `_pageSize` 1000 | **kept** (fixed, not an option) | the tenant's maximum |
| windows over 24 h split into 24 h requests, oldest first | **kept** | *live*: 24 h works, 25 h is a 400 ("1.04 days worth of data requested") |
| start clamped to 30-day retention, skipped part reported on stderr | **kept**, reported in the summary (`retention` warning) | *live*: a window past 30 days answers 200 with nothing; data exists to the 30-day edge |
| timestamps with milliseconds | **kept** | *live*: accepted |
| level words (`SEVERE ERROR FATAL`, `WARNING WARN CONFIG`, `INFO INFORMATION`, `DEBUG FINE FINER FINEST`), each level with the more severe | **kept** | |
| `--days` (default 1) overrides `--from/--to` | **fixed**: one window form, required ([ADR 0018](../adr/0018-time-input.md)) | *live*: pctl asked for 2 h returned 2,390 events from 24 h |
| a date alone or a time without a zone taken as UTC; an offset becomes `…-05:00.000Z` and fails | **fixed**: a zone is required, offsets converted | |
| stops after 100 pages per window, a warning on stderr, exit 0 | **fixed**: no page cap; `--max-events` sets `truncated` and `reason` | |
| `-l` numbers off by one (`1` meant as errors keeps warnings) | **fixed**: named levels; `-l 1` points at `--level error` | |
| levels filtered after download; lines whose level can't be read are kept | **fixed**: one tenant-side filter for `/payload/level`, `/payload/severity` and text lines starting with the level | *live*: same 220 events from idm-core as pctl's local filter, in 1 request instead of 3 pages |
| `--txid` sent to the tenant **and** re-checked on `payload.transactionId` | **fixed**: tenant only | a JSON event keeping the id elsewhere was dropped |
| only a 429 retried (4, 8, 16, 32 s, headers ignored); any other error fails the search | **fixed**: 429 waits for `X-RateLimit-Reset`; 5xx and network errors retried; pacing keeps 10 requests a minute for other readers | |
| all events held in memory and written at the end | **fixed**: written page by page | a killed search kept nothing |
| events re-built (`timestamp, type, source, payload`) and re-serialised (non-ASCII escaped in JSONL) | **fixed**: each event's exact text | *live*: 0 of 27 pctl lines were byte-identical to the tenant's; plog's 3,700 lines all were |
| default output: one pretty JSON document wrapping the events in metadata, on stdout | **fixed**: events to a file, a JSON summary on stdout, no metadata in the events | |
| `-c` defaults to `idm-config`; any name sent | **fixed**: `-c` required, checked against the tenant's list (cached) | *live*: an unknown source is a 400 "Source not found" |
| noise filter on by default (frodo's list) | **changed**: off; `--split-noise` moves, never drops | see below |
| noise filter also tests the event *type* against the logger list | **dropped** | a no-op |
| one source per request | **changed**: several, comma-joined | *live*: one request returns both, oldest first |

## tail

| pctl (`stream_logs`, used by its ELK streamer) | plog | Why |
|---|---|---|
| `GET /monitoring/logs/tail` with the cookie | **kept** | |
| a poll every 5 s | **kept** | 12 of the 60 requests a minute |
| any error ends the stream for good | **fixed**: keeps trying for 5 minutes; gaps over a minute reported; exit 4 after that | |
| no de-duplication | **fixed**: an event sent twice byte for byte is written once and counted | Ping's docs and frodo report re-sends; none seen live in 14 polls |
| levels and noise filtered after download | **fixed**: tenant-side levels; noise only with `--split-noise` | |
| text payloads wrapped as `{"message": …}` for Elasticsearch | **dropped** | a shipper concern ([shipping.md](../shipping.md)) |

## changes

`plog changes` (M8) starts from `services/log/change_service.py`, `core/log/change_models.py` and `cli/log.py`, read on 2026-12-22.

| pctl | plog | Why |
|---|---|---|
| object ids by kind: `endpoint/<name>`, `provisioner.openicf/<name>` (connector), `emailTemplate/<name>`, `mapping/<name>`, `access`, `repo.ds`; in am-config the LDAP names of scripts, journeys and SAML entities | **kept**, read the other way round: from the id to the kind | every change is named, also of kinds pctl doesn't know |
| `--type` and `--name`, one object per run | **changed**: every kind at once; `--type` takes a list, `--object` part of a name | the question is usually "what changed" |
| am-config and idm-config only | **changed**: also environment-access (ESVs, restarts, promotions, direct configuration) | on staging that is the only source with changes (*live*, 29 days) |
| `content`: the whole object after the change, printed | **fixed**: a masked diff; the original stays in `events.jsonl` | *live*: 2.2 MB for 22 changes of one endpoint; connector content holds credentials |
| `user_id` as recorded | **fixed**: the person behind `dsameuser`, by session | *live*: every journey save on the sandbox |
| one entry per event | **changed**: one entry per save | *live*: 4,559 events were 526 changes |
| a script's name turned into its id with the service account | **changed**: `--resolve` turns ids into names; without it, ids | works without a service account |
| `--days` (default 1) overrides `--from/--to` | **fixed**: one window, required | *live*: 0 or 1 changes found instead of 85 |
| `--format js` (scripts as arrays of lines) | **dropped** | the original is in the file |

## Noise: pctl, frodo then and now

- pctl's list is frodo's default list, unchanged in frodo-lib since at least January 2023 (identical in 4.12.0 and main 5.0.0-82): 97 AM logger names, matched exactly on `payload.logger`.
- frodo-cli's `log fetch` and `log tail` always apply it (or `~/.frodo/LoggingNoiseFilter.json`, which frodo refills with the defaults when it is missing or empty), and print `fetch` events over several lines.
- frodo's newer agent-facing `searchEvents` applies no noise list. Its newest noise handling (`debug journey`, Sept 2026) uses six narrow patterns (logger + exact message), added only after recurring on two or more tenants, held back and restored when a login fails; its notes say log level alone isn't a noise signal. frodo never treats text payloads as noise (they carry IDM script logging).
- On our tenants (*live*, 3,000-event samples): on a WARN-level sandbox, none of the 97 appeared; on a debug-level dev tenant, they were 35% of am-core, and six loggers not on the list another 19%.
- plog: no noise handling by default; `--split-noise` moves the 97 plus those six into `noise.jsonl` (dev tenant, live: 57% of a 15-minute search moved, none lost); `<home>/noise.json` adds or removes names. A frodo-style confirmed-pattern list fits v0.2's `patterns`.
