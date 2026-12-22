# Live tail and late events (researched 2026-12-21)

Why `plog tail` can miss events that `plog search` returns, what other log tools do about it, and what plog decided. Sources: our live measurement ([progress](../progress.md#2026-12-21)), frodo-lib main, and the tools' own docs and code (links per row). **[U]** marks an inference.

## What we measured

`plog tail` and pctl's own tail loop ran side by side for 30 s on a busy sandbox tenant (`am-everything,idm-core`); a `plog search` of the same span after the 1–3 minute lag returned 11,088 stored events.

- plog's tail missed 231 (2.1%), pctl's 55 (0.5%); the same 55 for both; all within one 2-second stretch.
- No tail returned an event that search didn't (nothing invented); search missed nothing.

The tail endpoint answers "what's new since this cookie", and the cookie follows the newest entry returned. An event stamped before that point but stored later (late or out-of-order ingestion) is never returned by a later poll. Which tool loses more depends on where its polls fall. Ping's docs call tail "for debugging only" and warn that slow polling can miss entries ([paic-log-api.md](paic-log-api.md#2-limits)).

## How other tools handle it

| Tool | How its tail works | Late events | Mitigation |
|---|---|---|---|
| Grafana Loki (`/loki/api/v1/tail`, `logcli --tail`) | the server pushes entries as they arrive | delivered, out of order; slow clients get `dropped_entries` | `delay_for` (0–5 s) to re-order ([HTTP API](https://grafana.com/docs/loki/latest/reference/loki-http-api/), [tail.go](https://github.com/grafana/loki/blob/main/pkg/querier/tail/tail.go)) |
| Google Cloud Logging (`gcloud alpha logging tail`) | a stream in the order received | delivered, out of order; rate-limited entries counted in `suppression_info` | `--buffer-window`, 2 s by default, up to 60 s ([live tailing](https://docs.cloud.google.com/logging/docs/view/streaming-live-tailing)) |
| AWS `aws logs tail --follow` | polls `FilterLogEvents` every 5 s from the newest event time seen | missed, silently (our case) | none ([tail.py](https://github.com/aws/aws-cli/blob/v2/awscli/customizations/logs/tail.py)); a CloudWatch connector fixed the same bug by reading no closer than 5 minutes to now ([issue](https://github.com/MeltanoLabs/tap-cloudwatch/issues/25)) |
| AWS CloudWatch Live Tail | the server streams recently ingested events | should be delivered **[U]**; sampling flagged | — ([StartLiveTail](https://docs.aws.amazon.com/AmazonCloudWatchLogs/latest/APIReference/API_StartLiveTail.html)) |
| Splunk indexed real-time search | repeated small searches over indexed data | missed: "will never be returned" without the delay | `indexed_realtime_disk_sync_delay`, 60 s ([real-time searches](https://help.splunk.com/en/splunk-enterprise/search/search-manual/10.4/search-and-report-in-real-time/about-real-time-searches-and-reports)) |
| Elastic detection rules and transforms | scheduled polls by checkpoint | missed, as their docs say | a look-back overlap, and `event.ingested` instead of event time; transforms default to a 60 s delay ([rule settings](https://www.elastic.co/docs/solutions/security/detect-and-alert/common-rule-settings), [checkpoints](https://www.elastic.co/docs/explore-analyze/transforms/transform-checkpoints)) |
| frodo (frodo-lib `createLogTailStream`), pctl | poll the PAIC tail endpoint | missed | none; frodo removes re-sent duplicates and its code says it doesn't attempt exactly-once delivery |

Patterns: tails the server pushes don't lose late events, they re-order them in a short buffer; tails that poll by event time lose them, and tools that need completeness stay behind now (60 s to 5 min), overlap a look-back window and de-duplicate, or poll by ingestion time; good tools report what they dropped. PAIC's API exposes no ingestion time, so for plog the proven fix is the overlap: search the span again after the lag and add what's missing.

## Measured again for M9 (2026-12-22)

- Tail runs behind: events came 20–25 s after they happened, 39 s at most, in 4 minutes on three tenants (896 events of the sources that log little). So a tail that stops has not seen its last half minute: in a busy 30 s, 3,933 of 7,380 stored events, none of them skipped.
- Skipping still happens: in 5 s in the middle of an unfiltered 70 s tail on the sandbox, 329 of 1,204 events never came; in the same 5 s test on dev, none was missing.
- A filter helps: over the same 70 s the tail that asked only for what matters lost fewer of those events than the unfiltered one.
- Tail and search return an event as the same bytes, so `--backfill` compares lines.

## Decision (2026-12-21)

Accepted for v0.1: tail stays a live view, and its help and the design say a complete record is a search of the same span once the lag has passed; M6's skill teaches agents that rule. `--backfill` (re-search the tailed span after the lag, add the missing events, count them) stays in the later features with this measurement as its evidence (built in M9 for `tail` and `watch`, [ADR 0025](../adr/0025-watch-and-incident.md)). Its cost on busy unfiltered sources is the reason to wait: idm-core logs about 18,000 events a minute, 18 pages of the shared 60 requests a minute.
