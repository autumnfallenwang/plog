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
import { runPatterns } from "./patterns-actions";

export const patterns: CommandSpec = {
  kind: "command",
  path: ["patterns"],
  section: "analysis",
  summary: "reduce messages to patterns, count them, and find the new ones",
  description:
    'Answers "which kinds of messages are these, and what is new": messages that differ only in ids, numbers and names become one pattern with a count, first and last time, and a transaction id to follow. With --baseline, patterns that weren\'t there before are marked.',
  usage:
    "plog patterns (<conn> -c <source[,source]> | --in <path>) (--since <dur> | --from <ts> --to <ts>) [--level <name>] [--baseline <span>] [--exclude-logger <list>]",
  needs: "log API key (nothing with --in)",
  args: [optionalConn],
  options: [
    { ...sourceOption, required: "unless --in", default: "with --in, every source in the file" },
    inOption,
    ...windowOptions,
    {
      flags: "--baseline <span>",
      description:
        "Compare with the time just before the window (a duration: 1h, 1d) or with a saved file (a path); patterns it doesn't have are marked new. A tenant is asked for at most 20,000 events (or --max-events), spread over that time.",
      type: "string",
      default: null,
    },
    {
      flags: "--exclude-logger <list>",
      description: "Leave out these loggers, comma-separated; * matches anything (scripts.*).",
      type: "list",
      default: null,
    },
    {
      flags: "--top <n>",
      description: "Patterns to show, most frequent first; patterns.json has all of them.",
      type: "integer",
      default: 10,
    },
    ...analysisFilters,
    outOption("patterns", "events.jsonl and patterns.json"),
    ...runOptions,
  ],
  env: [logSecretEnv],
  examples: [
    {
      comment: "Which errors does am-core have, and how many of each?",
      cmd: "plog patterns prod -c am-core --level error --since 1h",
    },
    {
      comment: "What is new since the hour before an outage?",
      cmd: "plog patterns prod -c am-core --level warn --from 2026-12-16T11:05:00Z --to 2026-12-16T11:30:00Z --baseline 1h",
    },
    {
      comment: "A saved file, compared with yesterday's, without journey scripts",
      cmd: "plog patterns --in today.jsonl --baseline yesterday.jsonl --exclude-logger 'scripts.*'",
    },
    {
      comment: "Which requests fail in AM, by path and status",
      cmd: "plog patterns dev -c am-access --since 1h -q '/payload/response/status eq \"FAILED\"'",
      level: 3,
    },
  ],
  output: {
    stdout: "one JSON summary: the top patterns, the new ones, next (a screen at most)",
    files:
      "<out>/events.jsonl (not with --in) and baseline.jsonl, the events exactly as sent; <out>/patterns.json, every pattern",
    fields: [
      ...commonFields,
      { name: "messages", description: "messages counted; idm-core writes one as several events" },
      { name: "left_out", description: "with --exclude-logger, messages it left out" },
      { name: "patterns", description: "how many different patterns there are" },
      { name: "not_grouped", description: "messages after the first 5,000 patterns that fit none" },
      {
        name: "vs_baseline",
        description:
          "{from, to, file, truncated, sampled, messages, new, gone}: sampled is true when the baseline held too many events and only a part, spread over it, was read; gone counts its patterns not seen in the window",
      },
      { name: "top_covers", description: "the share of messages the top list accounts for" },
      {
        name: "top",
        description:
          "{count, baseline, new, source, level, logger, template, cause, first, last, txid}",
      },
      { name: "also_new", description: "new patterns too rare for the top list" },
      { name: "next", description: "commands worth running next, with the window filled in" },
      { name: "files", description: "{events, patterns}" },
    ],
  },
  exitCodes: analysisExitCodes,
  notes: [
    "With the baseline_sampled warning, a rare pattern marked new may have been there before, and the baseline counts are those of the sample.",
    "In a template, <n>, <id>, <host>, <time> and the like stand for values that differ from message to message, <json:a,b> is a JSON value with those keys, and <*> is a word that differs between messages.",
    'cause is the root of the exception (the last "Caused by:"), the commonest one if they differ.',
    "Audit and access events have no message, so plog describes them: the journey and result, or the request and status.",
    "idm-core with --level: the tenant then leaves out the header line that names the logger, so those patterns have none.",
  ],
  seeAlso: ["plog stats", "plog search", "plog help filters", "plog help output"],
  run: runPatterns,
};
