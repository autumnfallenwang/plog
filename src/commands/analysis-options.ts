import { ExitCode } from "../core/exit";
import type { ArgSpec, CommandSpec, OptionSpec } from "../help/spec";
import { levelOption, queryOption } from "./log-options";

/** What the analysis commands share (ADR 0023), so their help says the same thing. */

export const optionalConn: ArgSpec = {
  name: "conn",
  description: "Connection profile with a log API key; leave it out with --in.",
  required: false,
};

export const inOption: OptionSpec = {
  flags: "--in <path>",
  description:
    "Read a saved file (or a folder of .jsonl files) from search, tail or feed instead of a tenant; no request is made.",
  type: "path",
  default: null,
};

export const windowOptions: readonly OptionSpec[] = [
  {
    flags: "--since <dur>",
    description: "Window ending now: 30m, 2h, 3d (units s, m, h, d; at most 30d).",
    type: "duration",
    required: "one of --since or --from with --to, unless --in",
    default: "with --in, the whole file",
  },
  {
    flags: "--from <ts>",
    description: "Window start, ISO 8601 with a zone: 2026-12-16T11:05:00Z.",
    type: "timestamp",
    required: "with --to, unless --since",
    default: null,
  },
  {
    flags: "--to <ts>",
    description: "Window end, the same format; at most a minute in the future.",
    type: "timestamp",
    required: "with --from, unless --since",
    default: null,
  },
];

export const analysisFilters: readonly OptionSpec[] = [
  queryOption,
  {
    flags: "--txid <id>",
    description: "Only events of this transaction.",
    type: "string",
    default: null,
    tenantSide: true,
  },
  levelOption,
];

export const maskOption: OptionSpec = {
  flags: "--mask",
  description:
    "Hide tokens, passwords, cookies and emails in what is printed and in the reports. By default values are shown as the tenant sent them; the events files always are.",
  type: "boolean",
};

export const runOptions: readonly OptionSpec[] = [
  {
    flags: "--max-events <n>",
    description: 'Stop after n events; the summary then says "truncated".',
    type: "integer",
    default: "no cap",
  },
  maskOption,
  {
    flags: "--strict",
    description: "Exit 5 instead of 0 when the result is truncated.",
    type: "boolean",
  },
];

export function outOption(command: string, files: string): OptionSpec {
  return {
    flags: "-o, --out <dir>",
    description: `Folder for ${files}.`,
    type: "path",
    default: `./plog-out/<conn>-${command}-<UTC time>/`,
  };
}

/** The summary fields every analysis command has. */
export const commonFields = [
  { name: "command, conn or in, sources", description: "what was read" },
  { name: "window", description: "{from, to}, UTC; null for a whole file" },
  { name: "filters", description: "{query, txid, level}: query is the whole filter used" },
  { name: "events", description: "events read" },
  {
    name: "repeats_skipped",
    description:
      "events the tenant sent twice, at the start of a page, counted once (not with --in)",
  },
  { name: "requests, rate_limit_waits", description: "what it cost (not with --in)" },
  { name: "truncated, reason", description: "true, and why, if the run stopped early" },
  { name: "covered", description: "{first, last}: timestamps of the first and last event read" },
  { name: "warnings", description: "as in search, and unreadable_lines (see: plog help output)" },
] as const;

export const analysisExitCodes: CommandSpec["exitCodes"] = [
  [ExitCode.Done, "done (also when 0 events or truncated)"],
  [ExitCode.Failure, "other failure, for example the output can't be written"],
  [
    ExitCode.Usage,
    "usage: bad options, unknown profile or source, no log key in the profile, no such file",
  ],
  [ExitCode.Auth, "the tenant refused the log key"],
  [ExitCode.Api, "API error after retries (events so far are in the file)"],
  [ExitCode.Truncated, "truncated, with --strict"],
];
