/**
 * Shipper configs for `plog feed`'s files (ADR 0021), as tested end to end in M6 against
 * Elasticsearch 8.11 (Filebeat 8.11, OpenTelemetry Collector 0.115) and Loki 3.3 (Grafana Alloy
 * 1.5, the Collector over OTLP) with real tenant events (docs/progress.md, 2026-12-21). plog runs
 * none of them (ADR 0012); these are starting points for the user's own.
 */

export const SHIPPERS = ["filebeat", "alloy", "otel", "es-template"] as const;
export type Shipper = (typeof SHIPPERS)[number];

export interface ShipSettings {
  /** The feed files to read. */
  path: string;
  /** An environment name, for the index name, a label or a resource attribute. */
  env: string;
  es: string;
  loki: string;
  /** For otel: which engines to send to. */
  to: ReadonlyArray<"es" | "loki">;
}

const q = (s: string) => JSON.stringify(s);

/** The index template that makes `logs-paic-*` work well: install once before Filebeat ships. */
export function esTemplate(): string {
  const t = {
    index_patterns: ["logs-paic-*"],
    data_stream: {},
    priority: 200,
    template: {
      mappings: {
        dynamic_templates: [
          {
            paic_message: {
              path_match: "paic.payload.message",
              mapping: { type: "match_only_text" },
            },
          },
          {
            paic_strings: {
              path_match: "paic.payload.*",
              match_mapping_type: "string",
              mapping: { type: "keyword", ignore_above: 1024 },
            },
          },
        ],
        properties: {
          "@timestamp": { type: "date" },
          service: { properties: { environment: { type: "keyword" } } },
          paic: {
            properties: {
              timestamp: { type: "date_nanos" },
              source: { type: "keyword" },
              type: { type: "keyword" },
              text: { type: "match_only_text" },
              payload: { type: "object", dynamic: true },
            },
          },
        },
      },
    },
    _meta: { description: "PAIC events from plog feed; idm-core's text lines searchable in full" },
  };
  return `${JSON.stringify(t, null, 2)}\n`;
}

export function filebeat(s: ShipSettings): string {
  return `# Filebeat (tested with 8.11 and 9.0) → Elasticsearch, for plog feed's files.
# Install the index template once first:
#   plog ship es-template > logs-paic.json
#   curl -X PUT ${s.es}/_index_template/logs-paic -H 'content-type: application/json' -d @logs-paic.json
# Events land in the data stream logs-paic-${s.env}; each gets an id from its own text, so an
# event shipped twice is stored once.
filebeat.inputs:
  - type: filestream
    id: plog-${s.env}
    paths: [${q(s.path)}]
    # plog feed never renames a file or reuses a name, so the path identifies it. Filebeat 9's
    # default (a fingerprint of the first 1,024 bytes) holds back smaller files without a warning.
    file_identity.path: ~
    prospector.scanner.fingerprint.enabled: false
    processors:
      # The event's own text identifies it: an event shipped twice gets the same id.
      - fingerprint:
          fields: ["message"]
          method: sha256
          target_field: "@metadata._id"
      - decode_json_fields:
          fields: ["message"]
          target: "paic"
          add_error_key: true
      # A field can't be an object (JSON events) and a string (idm-core's text lines) at once.
      - rename:
          when.equals: {paic.type: "text/plain"}
          fields: [{from: "paic.payload", to: "paic.text"}]
          ignore_missing: true
      - timestamp:
          field: paic.timestamp
          layouts: ["2006-01-02T15:04:05.999999999Z"]
          test: ["2026-12-22T02:17:22.852252525Z"]
      - drop_fields: {fields: ["message"], ignore_missing: true}
      - add_fields: {target: "", fields: {service.environment: ${q(s.env)}}}
setup.template.enabled: false
setup.ilm.enabled: false
output.elasticsearch:
  hosts: [${q(s.es)}]
  index: "logs-paic-${s.env}"
`;
}

export function alloy(s: ShipSettings): string {
  return `// Grafana Alloy (tested with 1.5) → Loki (tested with 3.3), for plog feed's files.
// Few labels (job, env, source); the transaction id and the level go in structured metadata.
// Keep Alloy's --storage.path on lasting disk: Loki doesn't drop an event shipped twice.
// Loki refuses entries more than about an hour older than the newest it has for the same
// stream: ship a long backfill before live events, not alongside them.
// Loki also refuses lines over 256 KB, which a few events are: raise max_line_size in Loki's
// limits_config to store them. Alloy then counts the whole batch as dropped, though Loki kept
// the rest; the event stays in the feed's files.
local.file_match "plog" {
  path_targets = [{"__path__" = ${q(s.path)}, "job" = "plog", "env" = ${q(s.env)}}]
}

loki.source.file "plog" {
  targets       = local.file_match.plog.targets
  forward_to    = [loki.process.plog.receiver]
  tail_from_end = false
}

loki.process "plog" {
  forward_to = [loki.write.default.receiver]

  stage.json {
    expressions = {ts = "timestamp", source = "source", lvl_json = "payload.level", lvl_env = "payload.severity", txid = "payload.transactionId"}
  }
  // idm-core's text lines start with their level: "WARNING: ...".
  stage.regex {
    expression = "\\"payload\\":\\"(?P<lvl_text>SEVERE|WARNING|INFO|CONFIG|FINE|FINER|FINEST):"
  }
  stage.template {
    source   = "level"
    template = "{{ or .lvl_json .lvl_env .lvl_text }}"
  }
  stage.timestamp {
    source = "ts"
    format = "RFC3339Nano"
  }
  stage.labels {
    values = {source = ""}
  }
  stage.structured_metadata {
    values = {txid = "", level = ""}
  }
  stage.label_drop {
    values = ["filename"]
  }
}

loki.write "default" {
  endpoint {
    url = ${q(`${s.loki.replace(/\/+$/, "")}/loki/api/v1/push`)}
  }
}
`;
}

export function otel(s: ShipSettings): string {
  const exporters: string[] = [];
  const names: string[] = [];
  if (s.to.includes("loki")) {
    exporters.push(`  otlphttp/loki:\n    endpoint: ${q(`${s.loki.replace(/\/+$/, "")}/otlp`)}`);
    names.push("otlphttp/loki");
  }
  if (s.to.includes("es")) {
    exporters.push(
      `  elasticsearch:\n    endpoints: [${q(s.es)}]\n    logs_index: "logs-paic-otel-${s.env}"`,
    );
    names.push("elasticsearch");
  }
  // Checked with Loki 3.3: 199 of 200 events arrived, and the Collector said "dropped_items": 200.
  const limit = s.to.includes("loki")
    ? `# Loki refuses lines over 256 KB, which a few events are: raise max_line_size in Loki's
# limits_config to store them. The Collector then reports the whole batch as dropped, though Loki
# kept the rest; the event stays in the feed's files.
`
    : "";
  return `# OpenTelemetry Collector contrib (tested with 0.115) → ${names.join(" and ")}, for plog feed's files.
# The body is the event's own line; source and transaction id become attributes (in Loki,
# structured metadata: trace_id). Keep the Collector's file storage if you add one: neither
# engine drops an event shipped twice from here.
${limit}receivers:
  filelog:
    include: [${q(s.path)}]
    start_at: beginning
    operators:
      - type: json_parser
        parse_to: attributes["paic"]
        timestamp:
          parse_from: attributes["paic"]["timestamp"]
          layout_type: gotime
          layout: "2006-01-02T15:04:05.999999999Z"
      - type: copy
        from: attributes["paic"]["source"]
        to: attributes["paic.source"]
      - type: copy
        if: 'attributes["paic"]["payload"] != nil and type(attributes["paic"]["payload"]) == "map" and attributes["paic"]["payload"]["transactionId"] != nil'
        from: attributes["paic"]["payload"]["transactionId"]
        to: attributes["trace.id"]
      - type: remove
        field: attributes["paic"]
processors:
  resource:
    attributes:
      - {key: service.name, value: plog, action: upsert}
      - {key: deployment.environment, value: ${q(s.env)}, action: upsert}
  batch: {}
exporters:
${exporters.join("\n")}
service:
  pipelines:
    logs:
      receivers: [filelog]
      processors: [resource, batch]
      exporters: [${names.join(", ")}]
`;
}

export function render(shipper: Shipper, s: ShipSettings): string {
  if (shipper === "filebeat") return filebeat(s);
  if (shipper === "alloy") return alloy(s);
  if (shipper === "otel") return otel(s);
  return esTemplate();
}
