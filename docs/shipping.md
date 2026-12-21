# Shipping plog's logs to Elastic or Loki

**Updated:** 2026-12-21

plog never runs a log backend ([ADR 0012](adr/0012-no-log-backends-ship-with-standard-tools.md)). To get PAIC logs into an Elastic or Loki you already run, use a standard route.

## Routes, best first

| Route | Elastic | Loki | Needs |
|---|---|---|---|
| 1. A vendor integration that polls PAIC itself | Elastic's **ForgeRock Identity Platform** integration (GA): Elastic Agent polls `/monitoring/logs` with the log key into `forgerock.*` data streams ([Elastic](https://www.elastic.co/docs/reference/integrations/forgerock)) | none found | a log key; it counts against the same 60 requests a minute |
| 2. PAIC pushes logs (OTLP) | PAIC log streaming → OpenTelemetry Collector → Elastic | PAIC → OTel Collector or Grafana Alloy → Loki's native `/otlp` ([Loki OTLP](https://grafana.com/docs/loki/latest/send-data/otel/)) | a tenant config change (`/environment/telemetry`, one per environment) and a collector the tenant can reach over HTTPS |
| 3. `plog tail` → JSONL file → a standard shipper | Elastic Agent / Filebeat (`filestream`) or OTel Collector (`filelog`) | Grafana Alloy (`loki.source.file`) or OTel Collector | nothing on the tenant; works on a laptop and for short live sessions |

Not current any more: Promtail (end of life 2026-03-02, replaced by Grafana Alloy: [Grafana](https://grafana.com/docs/alloy/latest/set-up/migrate/from-promtail/)) and the OTel Collector's old `lokiexporter` (removed; native OTLP is the supported path: [Grafana](https://grafana.com/docs/loki/latest/send-data/otel/native_otlp_vs_loki_exporter/)).

## Field mapping

Map once, the same way in every shipper: `@timestamp` from `timestamp`, `service` = am or idm, `log.level`, `event.dataset` = the log source, `trace.id` = `transactionId`. For Loki, keep labels to a few values (environment, source, level) and put the transaction id in structured metadata.

## Example configs (route 3)

Sketches, **not tested** (no shipper installed here). They assume plog writes one PAIC event per line as `{"timestamp", "type", "source", "payload"}`, already deduplicated. Replace the `<…>` placeholders.

**Filebeat → Elastic** (filestream handles file rotation; the fingerprint makes re-sent events the same document, so the data stream drops them as conflicts instead of duplicating):
```yaml
filebeat.inputs:
  - type: filestream
    id: plog-dev-live
    paths: ["/path/to/plog-out/dev-live*.jsonl"]
    parsers:
      - ndjson: {target: "paic", add_error_key: true}
    processors:
      - timestamp:
          field: paic.timestamp
          layouts: ["2006-01-02T15:04:05.999999999Z"]
      - fingerprint:
          fields: ["paic.timestamp", "paic.source", "paic.payload"]
          target_field: "@metadata._id"
setup.template.enabled: false          # use Elasticsearch's built-in logs-*-* data stream template
output.elasticsearch:
  hosts: ["https://<your-es>:9200"]
  api_key: "${ES_API_KEY}"
  index: "logs-paic.dev-default"
```

**Grafana Alloy → Loki** (few labels; the transaction id goes into structured metadata, not a label):
```alloy
local.file_match "plog" {
  path_targets = [{"__path__" = "/path/to/plog-out/dev-live*.jsonl", "env" = "dev"}]
}

loki.source.file "plog" {
  targets    = local.file_match.plog.targets
  forward_to = [loki.process.plog.receiver]
}

loki.process "plog" {
  stage.json {
    expressions = {ts = "timestamp", source = "source", level = "payload.level", txid = "payload.transactionId"}
  }
  stage.timestamp {
    source = "ts"
    format = "RFC3339Nano"
  }
  stage.labels {
    values = {source = "", level = ""}
  }
  stage.structured_metadata {
    values = {txid = ""}
  }
  forward_to = [loki.write.default.receiver]
}

loki.write "default" {
  endpoint {
    url = "http://<your-loki>:3100/loki/api/v1/push"
  }
}
```

**OpenTelemetry Collector (contrib) → Loki and/or Elastic** (one shipper for both; `file_storage` keeps read offsets so a restart doesn't re-send the file):
```yaml
extensions:
  file_storage: {directory: /var/lib/otelcol/storage}
receivers:
  filelog:
    include: [/path/to/plog-out/dev-live*.jsonl]
    start_at: beginning
    storage: file_storage
    operators:
      - type: json_parser
        timestamp:
          parse_from: attributes.timestamp
          layout_type: gotime
          layout: "2006-01-02T15:04:05.999999999Z07:00"
processors:
  resource:
    attributes:
      - {key: service.namespace, value: paic, action: upsert}
      - {key: deployment.environment, value: dev, action: upsert}
  batch: {}
exporters:
  otlphttp/loki:
    endpoint: http://<your-loki>:3100/otlp   # Loki needs allow_structured_metadata: true
  elasticsearch:
    endpoints: ["https://<your-es>:9200"]
    logs_index: logs-paic.dev-default
service:
  extensions: [file_storage]
  pipelines:
    logs:
      receivers: [filelog]
      processors: [resource, batch]
      exporters: [otlphttp/loki, elasticsearch]   # keep one or both
```

Before publishing these with a release: run each once against a test Elastic/Loki (a short `plog tail` file is enough) and check timestamps, dedupe on a re-sent file, and that `payload` text and JSON events both arrive.
