import { logSecretEnv } from "../help/shared";
import type { CommandSpec } from "../help/spec";
import {
  analysisExitCodes,
  analysisFilters,
  commonFields,
  inOption,
  optionalConn,
  outOption,
  runOptions,
  windowOptions,
} from "./analysis-options";
import { sourceOption } from "./log-options";
import { runStats } from "./stats-actions";

export const stats: CommandSpec = {
  kind: "command",
  path: ["stats"],
  section: "analysis",
  summary: "count events by time and fields, and point out what stands out",
  description:
    'Answers "how many, when, with what result" without printing events: a table of counts per time bucket, the largest groups, and anomalies such as a stretch without one successful login. The events themselves go to a file.',
  usage:
    "plog stats (<conn> | --in <path>) (--preset <name> | -c <source[,source]>) (--since <dur> | --from <ts> --to <ts>) [--by <dur>] [--group <field,…>] [-q <filter>]",
  needs: "log API key (nothing with --in)",
  args: [optionalConn],
  options: [
    {
      flags: "--preset <name>",
      description:
        "Sources, filter and fields for a usual question: logins, idm-traffic, esv-writes, restarts, or your own (see: plog help presets).",
      type: "string",
      default: null,
    },
    { ...sourceOption, required: "unless --preset or --in", default: "the preset's sources" },
    inOption,
    ...windowOptions,
    {
      flags: "--by <dur>",
      description: "Length of a time bucket: 5m, 1h, 1d. Buckets start on whole UTC units.",
      type: "duration",
      default: "chosen so the window has at most 48",
    },
    {
      flags: "--group <list>",
      description:
        "Fields to count by, comma-separated, named as in filters without /payload/: result, response/status, entries/info/treeName; also source and level.",
      type: "list",
      default: "the preset's fields, or source",
    },
    {
      flags: "--top <n>",
      description: "Groups to show; the rest are added up as (other).",
      type: "integer",
      default: 10,
    },
    ...analysisFilters,
    outOption("stats", "events.jsonl and stats.json"),
    ...runOptions,
  ],
  env: [logSecretEnv],
  examples: [
    {
      comment: "Did logins work today, and when did they not?",
      cmd: "plog stats prod --preset logins --since 24h",
    },
    {
      comment: "Failed journeys by name, per hour",
      cmd: "plog stats prod --preset logins --since 3d --by 1h --group result,entries/info/treeName",
    },
    {
      comment: "A saved file: which levels, without asking the tenant again",
      cmd: "plog stats --in plog-out/prod-search-20261216T120000Z --group source,level",
    },
    {
      comment: "Status codes of one OAuth path",
      cmd: "plog stats dev -c am-access --since 2h -q '/payload/http/request/path co \"access_token\"' --group response/statusCode",
      level: 3,
    },
  ],
  output: {
    stdout: "one JSON summary: groups, buckets, anomalies, next (a screen at most)",
    files:
      "<out>/events.jsonl, the events exactly as sent (not with --in); <out>/stats.json, every group and bucket",
    fields: [
      ...commonFields,
      { name: "group, by", description: "the fields counted by, and the bucket length" },
      {
        name: "groups",
        description: "{value: count}, largest first; several fields join as a | b",
      },
      {
        name: "buckets",
        description: "{start: {value: count}}, UTC; {} is a bucket without events",
      },
      { name: "earlier_buckets", description: "how many buckets only stats.json has (over 48)" },
      {
        name: "anomalies",
        description:
          "{kind, from, to, message}; kind is no_good_result, spike or silence (see NOTES)",
      },
      { name: "undated", description: "events without a readable timestamp, if any" },
      { name: "next", description: "commands worth running next, with the window filled in" },
      { name: "files", description: "{events, stats}" },
    ],
  },
  exitCodes: analysisExitCodes,
  notes: [
    "no_good_result: 10 minutes or more without a SUCCESSFUL (or the preset's good value) while at least 3 other results came, more in a row than the window's own success rate explains. Service accounts are left out of the logins preset, so they can't hide an outage.",
    "spike: a bucket with 10 or more, at least 4 times its group's median and 3 times the busiest tenth of the others. silence: buckets without events where there usually are 5 or more. Both need 6 whole buckets.",
    "A wrong password counts as a FAILED login only when the journey ends there; most journeys let the person try again first.",
    "An event without a field counts as (none).",
    "With --in, plog applies -c, -q, --level and the window itself, with the tenant's rules.",
  ],
  seeAlso: ["plog patterns", "plog search", "plog help presets", "plog help filters"],
  run: runStats,
};
