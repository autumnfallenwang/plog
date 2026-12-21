import { ExitCode } from "../core/exit";
import { logSecretEnv } from "../help/shared";
import type { CommandSpec } from "../help/spec";
import { connArg, levelOption, queryOption, sourceOption } from "./log-options";

export const tail: CommandSpec = {
  kind: "command",
  path: ["tail"],
  section: "logs",
  summary: "stream live log events to a file, de-duplicated",
  description:
    "Polls the tenant's tail endpoint for all the sources in one request, paced so other readers keep their share of the rate limit, and drops the batches the endpoint sends twice. Keeps going through rate limits and network errors.",
  usage:
    "plog tail <conn> -c <source[,source]> [-q <filter>] [--level <name>] [-o <file.jsonl>] [--duration <dur>] [--echo [--no-mask]]",
  needs: "log API key",
  args: [connArg],
  options: [
    sourceOption,
    queryOption,
    levelOption,
    {
      flags: "-o, --out <file>",
      description: "The JSONL file to write.",
      type: "path",
      default: "./plog-out/<conn>-tail-<UTC time>.jsonl",
    },
    {
      flags: "--duration <dur>",
      description: "Stop after this long: 10m, 2h.",
      type: "duration",
      default: "until Ctrl-C",
    },
    {
      flags: "--echo",
      description:
        "Print the events on stdout as they arrive, for a person watching, instead of a progress line a minute.",
      type: "boolean",
    },
    {
      flags: "--no-mask",
      description:
        "With --echo: show tokens, JWTs, emails and Authorization values unmasked. The file always keeps events as returned.",
      type: "boolean",
    },
  ],
  env: [logSecretEnv],
  examples: [
    {
      comment: "Record two sources during a 20-minute test (run it in the background)",
      cmd: "plog tail dev -c am-authentication,idm-core -o live.jsonl --duration 20m",
    },
    {
      comment: "Errors as they happen, for a person watching (masked)",
      cmd: "plog tail dev -c am-core --level error --echo",
    },
    {
      comment: "Only one journey's authentication events",
      cmd: "plog tail dev -c am-authentication -q '/payload/entries/info/treeName eq \"Login\"' --duration 10m",
    },
    {
      comment: "Events arrive 1–3 minutes late: keep tailing 3 minutes after a 20-minute test",
      cmd: "plog tail dev -c am-core -o live.jsonl --duration 23m",
      level: 3,
    },
  ],
  output: {
    stdout:
      "one progress line a minute (events per source, duplicates dropped), or the events with --echo; then one JSON summary",
    files: "<out>: one event per line as returned, de-duplicated",
    fields: [
      { name: "command, conn, sources", description: "what was run" },
      { name: "events", description: "events written, per source" },
      { name: "duplicates", description: "re-sent events dropped" },
      { name: "errors", description: "API and network errors survived" },
      { name: "gaps", description: "spans when polling fell behind and events may be missing" },
      { name: "seconds", description: "how long it ran" },
      { name: "file", description: "path of the JSONL file" },
    ],
  },
  exitCodes: [
    [ExitCode.Done, "stopped by --duration or Ctrl-C"],
    [ExitCode.Failure, "other failure, for example the file can't be written"],
    [ExitCode.Usage, "usage: bad options, unknown profile or source, no log key in the profile"],
    [ExitCode.Auth, "the tenant refused the log key"],
    [ExitCode.Api, "gave up after repeated API errors (events so far are in the file)"],
  ],
  notes: [
    "Events reach the API 1–3 minutes late: keep tailing 3 minutes after the thing you're watching ends.",
    "Run one tail per environment: the 60 requests a minute are shared with every other reader (see: plog help rate-limits).",
    "The endpoint re-sends batches; plog drops the duplicates and counts them.",
  ],
  seeAlso: ["plog search", "plog help rate-limits", "plog help time"],
  milestone: "M5",
};
