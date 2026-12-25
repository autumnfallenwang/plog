import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { render, type ShipSettings } from "../../src/core/ship";
import { run } from "../helpers";

/**
 * The shipper configs plog ship prints. These exact texts (rendered for a test environment) were
 * run with Filebeat 8.11, Grafana Alloy 1.5 and the OpenTelemetry Collector 0.115 against
 * Elasticsearch 8.11 and Loki 3.3 in M6 (docs/progress.md). These tests keep the parts that made
 * them work from changing by accident.
 */
const S: ShipSettings = {
  path: "/var/lib/plog/prod/feed-*.jsonl",
  env: "prod",
  es: "https://es.example.com:9200",
  loki: "http://loki.example.com:3100/",
  to: ["es", "loki"],
};

describe("plog ship configs", () => {
  it("filebeat: fingerprint ids, text payloads apart, the event's own time, the env's data stream", () => {
    const cfg = parse(render("filebeat", S));
    const input = cfg["filebeat.inputs"][0];
    expect(input.paths).toEqual([S.path]);
    // Filebeat 9 identifies files by their first 1,024 bytes and holds back smaller ones.
    expect(input["file_identity.path"]).toBeNull();
    expect(input["prospector.scanner.fingerprint.enabled"]).toBe(false);
    const procs = input.processors.map((p: Record<string, unknown>) => Object.keys(p)[0]);
    expect(procs).toEqual([
      "fingerprint",
      "decode_json_fields",
      "rename",
      "timestamp",
      "drop_fields",
      "add_fields",
    ]);
    expect(input.processors[0].fingerprint).toMatchObject({
      fields: ["message"],
      target_field: "@metadata._id",
    });
    expect(input.processors[2].rename).toMatchObject({
      "when.equals": { "paic.type": "text/plain" },
      fields: [{ from: "paic.payload", to: "paic.text" }],
    });
    expect(cfg["output.elasticsearch"]).toEqual({ hosts: [S.es], index: "logs-paic-prod" });
  });

  it("es-template: logs-paic-* with full-text text lines and exact-match payload strings", () => {
    const t = JSON.parse(render("es-template", S));
    expect(t.index_patterns).toEqual(["logs-paic-*"]);
    expect(t.composed_of).toBeUndefined(); // self-contained: built-in component names differ by version
    expect(t.template.mappings.properties.paic.properties.text.type).toBe("match_only_text");
    expect(t.template.mappings.properties.paic.properties.timestamp.type).toBe("date_nanos");
    expect(t.template.mappings.dynamic_templates[1].paic_strings.mapping).toEqual({
      type: "keyword",
      ignore_above: 1024,
    });
  });

  it("alloy: few labels, the id and level in structured metadata, the push URL", () => {
    const cfg = render("alloy", S);
    expect(cfg).toContain(`"__path__" = "${S.path}", "job" = "plog", "env" = "prod"`);
    expect(cfg).toContain("forward_to = [loki.write.default.receiver]");
    expect(cfg).toContain('values = {txid = "", level = ""}');
    expect(cfg).toContain('values = ["filename"]');
    expect(cfg).toContain('url = "http://loki.example.com:3100/loki/api/v1/push"');
    expect(cfg).toContain("(?P<lvl_text>SEVERE|WARNING|INFO|CONFIG|FINE|FINER|FINEST):");
  });

  it("otel: the original line as the body, to one engine or both", () => {
    const both = parse(render("otel", S));
    expect(both.receivers.filelog.include).toEqual([S.path]);
    expect(both.service.pipelines.logs.exporters).toEqual(["otlphttp/loki", "elasticsearch"]);
    expect(both.exporters["otlphttp/loki"].endpoint).toBe("http://loki.example.com:3100/otlp");
    expect(both.exporters.elasticsearch.logs_index).toBe("logs-paic-otel-prod");
    const loki = parse(render("otel", { ...S, to: ["loki"] }));
    expect(Object.keys(loki.exporters)).toEqual(["otlphttp/loki"]);
  });

  it("the configs for Loki name its line limit, and only those", () => {
    for (const cfg of [
      render("alloy", S),
      render("otel", S),
      render("otel", { ...S, to: ["loki"] }),
    ])
      expect(cfg).toMatch(/256 KB[\s\S]*max_line_size/);
    expect(render("otel", { ...S, to: ["es"] })).not.toContain("max_line_size");
    expect(render("filebeat", S)).not.toContain("max_line_size");
  });

  it("plog ship prints them, and refuses an unknown shipper or an env no index can carry", async () => {
    const r = await run(["ship", "alloy", "--env", "prod", "--path", S.path, "--loki", S.loki]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(render("alloy", { ...S, to: ["es", "loki"] }));
    const typo = await run(["ship", "filbeat"]);
    expect(typo.code).toBe(2);
    expect(typo.err).toMatch(/unknown shipper filbeat \(did you mean filebeat\?\)/);
    const upper = await run(["ship", "filebeat", "--env", "Prod"]);
    expect(upper.code).toBe(2);
    expect(upper.err).toContain("try:  plog ship filebeat --env prod");
  });
});
