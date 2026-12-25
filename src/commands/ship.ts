import { ExitCode, UsageError } from "../core/exit";
import { render, SHIPPERS, type Shipper } from "../core/ship";
import { closest } from "../core/suggest";
import type { CommandSpec, RunContext } from "../help/spec";

/** plog ship: prints a shipper config for plog feed's files (ADR 0021); sends no request. */
async function runShip(ctx: RunContext): Promise<ExitCode> {
  const { io } = ctx;
  const shipper = ctx.args[0] as string;
  const o = ctx.opts as { path?: string; env?: string; es?: string; loki?: string; to?: string };
  if (!(SHIPPERS as readonly string[]).includes(shipper)) {
    const guess = closest(shipper, SHIPPERS);
    throw new UsageError({
      message: `unknown shipper ${shipper}${guess ? ` (did you mean ${guess}?)` : ""}.`,
      why: `plog prints configs for ${SHIPPERS.join(", ")}.`,
      tries: [`plog ship ${guess ?? "alloy"}`],
    });
  }
  const env = o.env ?? "default";
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(env)) {
    throw new UsageError({
      message: `--env ${env} can't be part of an index or label name.`,
      why: "Use lower-case letters, digits, - and _ (Elasticsearch index names allow no upper case).",
      tries: [
        `plog ship ${shipper} --env ${env.toLowerCase().replace(/[^a-z0-9_-]/g, "-") || "prod"}`,
      ],
    });
  }
  const to = (o.to ?? "es,loki").split(",").map((t) => t.trim());
  if (to.length === 0 || to.some((t) => t !== "es" && t !== "loki")) {
    throw new UsageError({
      message: `--to ${o.to}: the engines are es and loki.`,
      tries: [`plog ship ${shipper} --to loki`],
    });
  }
  io.out(
    render(shipper as Shipper, {
      path: o.path ?? "./plog-out/*-feed/feed-*.jsonl",
      env,
      es: o.es ?? "http://localhost:9200",
      loki: o.loki ?? "http://localhost:3100",
      to: to as Array<"es" | "loki">,
    }),
  );
  return ExitCode.Done;
}

export const ship: CommandSpec = {
  kind: "command",
  path: ["ship"],
  section: "logs",
  summary: "print a tested shipper config for plog feed's files",
  description:
    "Prints a config for a standard shipper that carries plog feed's files into a log engine: Filebeat into Elasticsearch, Grafana Alloy into Loki, the OpenTelemetry Collector into either, and the Elasticsearch index template Filebeat's data needs. Each was tested end to end with real tenant events. plog runs none of them; adjust the printed config to your setup.",
  usage:
    "plog ship <filebeat|alloy|otel|es-template> [--path <glob>] [--env <name>] [--es <url>] [--loki <url>] [--to <engines>]",
  needs: "nothing (prints text and sends no request)",
  args: [
    {
      name: "shipper",
      description:
        "filebeat (into Elasticsearch), alloy (into Loki), otel (into either), or es-template (the index template, installed once before Filebeat ships).",
      required: true,
    },
  ],
  options: [
    {
      flags: "--path <glob>",
      description: "The feed files the shipper reads.",
      type: "string",
      default: "./plog-out/*-feed/feed-*.jsonl",
    },
    {
      flags: "--env <name>",
      description:
        "An environment name: part of the index name (logs-paic-<env>), a label in Loki, a resource attribute for otel.",
      type: "string",
      default: "default",
    },
    {
      flags: "--es <url>",
      description: "Elasticsearch's URL.",
      type: "string",
      default: "http://localhost:9200",
    },
    {
      flags: "--loki <url>",
      description: "Loki's URL.",
      type: "string",
      default: "http://localhost:3100",
    },
    {
      flags: "--to <engines>",
      description: "For otel: es, loki, or es,loki.",
      type: "list",
      default: "es,loki",
    },
  ],
  examples: [
    {
      comment: "Loki: a Grafana Alloy config for a production feed's folder",
      cmd: "plog ship alloy --path '/var/lib/plog/prod/feed-*.jsonl' --env prod --loki http://loki:3100",
    },
    {
      comment: "Elasticsearch: install the index template once, then run Filebeat with the config",
      cmd: "plog ship es-template > logs-paic.json && plog ship filebeat --env prod --es https://es.example.com:9200 > filebeat.yml",
    },
    {
      comment: "The OpenTelemetry Collector into Loki only",
      cmd: "plog ship otel --to loki --env dev",
    },
  ],
  output: { stdout: "the config, ready to save to a file and adjust" },
  exitCodes: [
    [ExitCode.Done, "printed"],
    [ExitCode.Failure, "other failure"],
    [ExitCode.Usage, "usage: an unknown shipper, or an --env that can't name an index"],
  ],
  notes: [
    "Elasticsearch: install es-template first; each event gets an id from its own text, so an event shipped twice is stored once, and idm-core's text lines are searchable in full.",
    "Loki keeps no id: keep the shipper's read positions (Alloy's --storage.path) on lasting disk, or a restart ships events twice. It also refuses entries more than about an hour older than the newest of their stream: ship a long backfill before live events, not alongside them.",
    "Loki refuses lines over 256 KB, and a few events are larger: to store them, raise max_line_size in Loki's limits_config. The shipper then reports the whole batch as dropped, though only the large event is missing. It stays in the feed's files.",
    "The files keep the original events; these configs add the fields an engine needs (time, level, source, transaction id).",
  ],
  seeAlso: ["plog feed", "plog help shipping"],
  run: runShip,
};
