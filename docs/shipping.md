# Shipping PAIC logs to Elasticsearch, Loki or another engine

**Updated:** 2026-12-25 (Loki's line limit; tested end to end in M6, 2026-12-21)

plog never runs a log backend and has no per-backend output ([ADR 0012](adr/0012-no-log-backends-ship-with-standard-tools.md)). It gets the events out of PAIC; a standard shipper you already run carries them into the engine you already run.

## Routes

| Route | Elasticsearch | Loki | Needs |
|---|---|---|---|
| **plog feed → files → a standard shipper** (tested) | Filebeat, or the OpenTelemetry Collector | Grafana Alloy, or the OpenTelemetry Collector over OTLP | a log key and somewhere for plog and the shipper to run; nothing on the tenant |
| A vendor integration that polls PAIC itself | Elastic's **ForgeRock Identity Platform** integration: Elastic Agent polls `/monitoring/logs` with the log key ([Elastic](https://www.elastic.co/docs/reference/integrations/forgerock)) | none found | a log key; it spends the same shared 60 requests a minute |
| PAIC pushes logs (OTLP) | log streaming → OpenTelemetry Collector → Elasticsearch | → OTel Collector or Alloy → Loki's `/otlp` | a tenant config change (`/environment/telemetry`, one per environment) and a collector the tenant can reach |

**Why `feed` and not `tail`:** tail's endpoint skips events the tenant stores late (0.5–2% of a busy 30 s, [research](research/tail-late-events.md)); feed searches a couple of minutes behind live, overlaps its windows and resumes from a state file, so it misses nothing and repeats nothing ([ADR 0021](adr/0021-feed-complete-lagged-resumable.md)). Side by side into the same Elasticsearch, over 64 s of a busy sandbox: pctl's ELK streamer missed 446 of the 16,894 events the tenant stored (2.64%) and stored 100 twice; `plog feed` with Filebeat missed none and stored none twice. The price is delay: pctl's events were searchable about 25 s after they happened, the feed's after 2 to 4 minutes.

## The configs: `plog ship`

```
plog feed prod -c am-everything,environment-access -o /var/lib/plog/prod      # the events
plog ship es-template > logs-paic.json                                        # Elasticsearch, once
plog ship filebeat --path '/var/lib/plog/prod/feed-*.jsonl' --env prod --es https://es:9200
plog ship alloy    --path '/var/lib/plog/prod/feed-*.jsonl' --env prod --loki http://loki:3100
plog ship otel     --path '/var/lib/plog/prod/feed-*.jsonl' --env prod --to es,loki
```

The printed configs are the ones tested below, with your path, environment and URLs filled in.

## Tested (M6, 2026-12-21)

Real sandbox events from `plog feed` (8,793: 8,308 of `idm-core`'s text lines and 485 JSON events from `am-access`, `am-authentication` and `environment-access`, after a stop and restart), shipped with the configs `plog ship` prints, into an Elasticsearch started in Docker for the test and an existing Loki. The test data was deleted afterwards.

| Shipper | Engine | Events arrived | Checked |
|---|---|---|---|
| Filebeat 8.11 | Elasticsearch 8.11 | 8,793 of 8,793 | shipped twice from scratch: still 8,793; a field query (`eventName`) and a full-text query (`SEVERE` in idm-core's lines) match the files exactly; every JSON event keeps its transaction id |
| Filebeat 8.11, reading while the feed wrote | Elasticsearch 8.11 | 60,023 of 60,023 | the feed wrote and rotated 58 files; Filebeat was killed after 8,353 events and started again: none missing, none stored twice |
| Filebeat 9.0 | Elasticsearch 8.11 | 10 of 10 (made-up events) | files under 1,024 bytes are read at once, and a restart repeats nothing |
| Grafana Alloy 1.5 | Loki 3.3 | 8,787–8,791 of 8,793 | the missing few were the oldest of a 1-hour backfill (see Loki below); levels and the transaction id are queryable |
| OpenTelemetry Collector 0.115 | Elasticsearch 8.11 and Loki 3.3 (OTLP) | 8,793 and 8,785–8,793 | the body is the event's original line; the transaction id is an attribute (`trace_id` in Loki's structured metadata) |

## Find a request by its transaction id

Search for the beginning of the id. Most events carry it with a suffix (`<id>/0`, `<id>/0/1`), so an exact search finds little or nothing.

| Engine, shipped with | Search |
|---|---|
| Elasticsearch, Filebeat | `paic.payload.transactionId: <id>*` in Kibana, or a `prefix` query on that field |
| Elasticsearch, the Collector | the id in quotes, as full text: `"<id>"` |
| Loki, Alloy | `{job="plog"} \| txid =~ "<id>.*"` |
| Loki, the Collector | `{service_name="plog"} \| trace_id =~ "<id>.*"` |

All four found every event of a request sent during a live feed (2026-12-22). idm-core's text lines have no such field: search their text for the id, in Loki with `|= "<id>"`.

## What each engine needs

**Elasticsearch**
- Install the index template first (`plog ship es-template`). Without it, Elasticsearch's built-in `logs` template stores strings as keywords that ignore anything over 1,024 characters: idm-core's lines (up to 3.5 KB) were stored but couldn't be searched. The template makes `paic.text` full-text (`match_only_text`), payload strings exact-match keywords (and `payload.message` full-text), and keeps the event's nanosecond time (`paic.timestamp`, `date_nanos`). It is self-contained, because the built-in component templates are named differently from one version to the next.
- A field can't be an object for JSON events and a string for idm-core's text lines, so the Filebeat config moves text payloads to `paic.text` (pctl's streamer wrapped them in `{"message": …}` for the same reason).
- Each event's id is a fingerprint of its own text: an event shipped twice is stored once.
- Filebeat 9 recognises a file by its first 1,024 bytes and, without a warning, doesn't read a smaller one, so a quiet source's events would wait. The printed config identifies files by path instead, which is safe here: `plog feed` never renames a file or reuses a name.

**Loki**
- Keep the labels few: `job`, `env` and `source`; the transaction id and the level go in structured metadata (`allow_structured_metadata`, on by default with schema v13). The level comes from `payload.level`, from environment-access's `payload.severity`, or from the start of an idm-core line.
- Loki keeps no id, so an event shipped twice is stored twice: keep the shipper's read positions on lasting disk (Alloy's `--storage.path`; the Collector's `file_storage` extension).
- Loki refuses an entry more than about an hour older than the newest it already has for the same stream (half of `max_chunk_age`, 2 h by default), and anything older than `reject_old_samples_max_age` (often a week). In the test, the oldest events of a 1-hour backfill shipped alongside newer ones were refused. Ship a long backfill on its own, before live events.
- Loki refuses lines over 256 KB (`max_line_size` in its `limits_config`), and a few events are larger: in a day of 1.4 million events on a dev tenant one was, a 273 KB line of idm-core. To store them, raise the limit, for example `max_line_size: 1MB`. The event stays in the feed's files either way.
- The shipper's own numbers mislead here: it reports the whole batch as dropped, though Loki keeps the rest of it. Checked with 200 made-up events, one of them 300 KB, and Loki 3.3: with the default limit 199 arrived, while Alloy 1.5 and the Collector 0.115 each reported 200 dropped; with `max_line_size: 1MB` all 200 arrived whole, through both.

**Anything else** that reads JSON lines (Vector, Fluent Bit, Splunk's universal forwarder, Datadog's agent): one event per line, exactly as PAIC returned it (`payload`, `source`, `timestamp`, `type`). Use `timestamp` (RFC 3339, nanoseconds) for time, `source` as the stream, `payload.transactionId` as the trace id, `payload.level` or `payload.severity` or the start of a text line for the level, and keep text payloads (`type: text/plain`) apart from JSON ones.
