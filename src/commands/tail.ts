import { ExitCode } from "../core/exit";
import { logSecretEnv } from "../help/shared";
import type { CommandSpec } from "../help/spec";
import { connArg, levelOption, queryOption, sourceOption } from "./log-options";
import { runTail } from "./tail-actions";

export const tail: CommandSpec = {
  kind: "command",
  path: ["tail"],
  section: "logs",
  summary: "stream live log events to a file, de-duplicated",
  description:
    "Polls the tenant's tail endpoint for all the sources in one request, paced so other readers keep their share of the rate limit, and drops the batches the endpoint sends twice. Keeps going through rate limits and network errors.",
  usage:
    "plog tail <conn> -c <source[,source]> [-q <filter>] [--level <name>] [-o <file.jsonl>] [--duration <dur>] [--split-noise] [--backfill] [--echo [--no-mask]]",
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
        "Print the events on stdout as they arrive (masked unless --no-mask); the summary then goes to stderr.",
      type: "boolean",
    },
    {
      flags: "--split-noise",
      description:
        "Move events from the noise list's loggers into noise.jsonl beside the events file (<out>.noise.jsonl). Off by default: every event is kept as returned.",
      type: "boolean",
    },
    {
      flags: "--backfill",
      description:
        "When it stops, wait until late events have arrived (3 minutes), search the same span once more and write what tail missed to <out>.late.jsonl. Costs a request for each 1,000 stored events.",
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
      "one JSON summary when it stops; with --echo, the events as they arrive instead (one per line), and the summary goes to stderr. A progress line a minute goes to stderr",
    files:
      "<out>: one event per line exactly as the tenant sent it; an event the endpoint sends twice is written once",
    fields: [
      { name: "command, conn, sources", description: "what was run" },
      {
        name: "filters",
        description: "{query, level, split_noise}: what the tenant was asked for",
      },
      { name: "events", description: "events written, per source (the event's own source field)" },
      { name: "total", description: "events written" },
      { name: "duplicates", description: "re-sent events dropped" },
      { name: "noise", description: "with --split-noise, {events, file}; otherwise null" },
      { name: "errors", description: "API and network errors survived" },
      {
        name: "gaps",
        description:
          "{from, to, why}: spans when polls failed for over a minute, or a poll came back full, so events may be missing",
      },
      {
        name: "backfill",
        description:
          "with --backfill, {events, skipped, stored, file, incomplete}: events tail didn't bring, of all stored in the span. skipped are those it passed over; the others hadn't arrived when it stopped. Otherwise null",
      },
      {
        name: "polls, requests, rate_limit_waits",
        description: "tail calls, HTTP requests, pauses for the rate limit",
      },
      { name: "seconds", description: "how long it ran" },
      { name: "stopped_by", description: "duration, interrupt (Ctrl-C) or errors" },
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
    "It polls every 5 s (12 of the 60 requests a minute) and waits for the next minute when the tenant says fewer than 10 are left. Through errors it keeps trying for 5 minutes, then exits 4.",
    "The first poll returns about the last 15 s, so the file starts a little before the command.",
    "The tail endpoint can skip events the tenant stores late (measured live: 0.5–2% of a busy 30 s, around one poll). tail is for watching; for a complete record, add --backfill, or search the same span once 3 minutes have passed.",
  ],
  seeAlso: ["plog search", "plog watch", "plog help rate-limits", "plog help time"],
  pctlNames: {
    "--component": { plog: "--source", why: "plog calls a log source a source (-c is the same)" },
    "-l": {
      plog: "--level",
      why: "plog names levels: pctl's -l 1 was meant as errors but kept warnings too",
      values: { "1": "error", "2": "info", "3": "debug", "4": "all" },
    },
    "--log-level": {
      plog: "--level",
      why: "plog names levels: pctl's -l 1 was meant as errors but kept warnings too",
      values: { "1": "error", "2": "info", "3": "debug", "4": "all" },
    },
    "--no-default-noise-filter": {
      why: "plog keeps every event by default; --split-noise moves the noise list's loggers to noise.jsonl",
    },
  },
  run: runTail,
};
