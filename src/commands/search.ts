import { ExitCode } from "../core/exit";
import { logSecretEnv } from "../help/shared";
import type { CommandSpec } from "../help/spec";
import { connArg, levelOption, queryOption, sourceOption } from "./log-options";

export const search: CommandSpec = {
  kind: "command",
  path: ["search"],
  section: "logs",
  summary: "fetch matching log events to a file and print a JSON summary",
  description:
    "Events go to a file page by page, so a killed run keeps what it had; stdout gets one short JSON summary that says which window was searched, how many events matched, and whether the result is complete.",
  usage:
    "plog search <conn> -c <source[,source]> (--from <ts> --to <ts> | --since <dur>) [-q <filter>] [--txid <id>] [--level <name>] [-o <dir>] [--max-events <n>] [--no-noise-filter] [--strict]",
  needs: "log API key",
  args: [connArg],
  options: [
    sourceOption,
    {
      flags: "--since <dur>",
      description: "Window ending now: 30m, 2h, 3d (units s, m, h, d; at most 30d).",
      type: "duration",
      required: "one of --since or --from with --to",
      default: null,
    },
    {
      flags: "--from <ts>",
      description:
        "Window start, ISO 8601 with a zone: 2026-12-16T11:05:00Z, or 2026-12-16T06:05:00-05:00.",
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
    queryOption,
    {
      flags: "--txid <id>",
      description:
        "Only events of this transaction (the x-forgerock-transactionid response header).",
      type: "string",
      default: null,
      tenantSide: true,
    },
    levelOption,
    {
      flags: "-o, --out <dir>",
      description: "Folder for events.jsonl.",
      type: "path",
      default: "./plog-out/<conn>-search-<UTC time>/",
    },
    {
      flags: "--max-events <n>",
      description: 'Stop after n events; the summary then says "truncated".',
      type: "integer",
      default: "no cap",
    },
    {
      flags: "--no-noise-filter",
      description:
        "Keep events from plog's list of noisy loggers (the only filter applied after download).",
      type: "boolean",
    },
    {
      flags: "--strict",
      description: "Exit 5 instead of 0 when the result is truncated.",
      type: "boolean",
    },
  ],
  env: [logSecretEnv],
  examples: [
    {
      comment: "Errors in am-core in the last 30 minutes",
      cmd: "plog search prod -c am-core --level error --since 30m",
    },
    {
      comment: "One transaction across AM and IDM",
      cmd: "plog search prod -c am-access,am-core,idm-access --txid 00-abc… --since 2h",
    },
    {
      comment: "Config changes on a day (JSON payloads: filter on fields)",
      cmd: "plog search prod -c idm-config --from 2026-12-15T00:00:00Z --to 2026-12-16T00:00:00Z -q '/payload/objectId eq \"repo.ds\"'",
    },
    {
      comment: "Text payloads (idm-core lines): match text, not fields; co ignores case",
      cmd: "plog search dev -c idm-core --since 1h -q '/payload co \"SEVERE\"'",
    },
    {
      comment: "A local time works with its offset; the summary shows UTC",
      cmd: "plog search prod -c am-authentication --from 2026-12-16T06:00:00-05:00 --to 2026-12-16T07:00:00-05:00",
      level: 3,
    },
    {
      comment: "Fail (exit 5) instead of returning a partial result",
      cmd: "plog search prod -c idm-core --since 2h --max-events 50000 --strict",
      level: 3,
    },
  ],
  output: {
    stdout:
      "one JSON summary: window, sources, filters, events, truncated, covered, warnings, file (see: plog help output)",
    files: "<out>/events.jsonl, one event per line as returned, written as pages arrive",
    fields: [
      { name: "command, conn, sources", description: "what was run" },
      { name: "window", description: "{from, to}: the window searched, UTC" },
      {
        name: "filters",
        description: "{query, txid, noise_filter}: what the tenant was asked for",
      },
      { name: "events", description: "events written to the file" },
      { name: "pages, requests", description: "API pages read and requests made" },
      { name: "rate_limit_waits", description: "times plog paused for the shared rate limit" },
      { name: "seconds", description: "how long the run took" },
      { name: "truncated", description: "true if the run stopped early" },
      { name: "reason", description: "why it stopped early (only when truncated)" },
      { name: "covered", description: "{first, last}: timestamps of the first and last event" },
      {
        name: "warnings",
        description: "recent_window, field_filter_split, split_entries, retention (see NOTES)",
      },
      { name: "file", description: "path of events.jsonl" },
    ],
  },
  exitCodes: [
    [ExitCode.Done, "done (also when 0 events or truncated)"],
    [ExitCode.Failure, "other failure, for example the output can't be written"],
    [ExitCode.Usage, "usage: bad options, unknown profile or source, no log key in the profile"],
    [ExitCode.Auth, "the tenant refused the log key"],
    [ExitCode.Api, "API error after retries (events so far are in the file)"],
    [ExitCode.Truncated, "truncated, with --strict"],
  ],
  notes: [
    "There is no default window: give --since, or --from with --to. Times need a zone (Z or an offset).",
    "Events reach the API 1–3 minutes late, so a window ending now may be incomplete: every --since search carries a recent_window warning. That is expected.",
    'Results come oldest first: if truncated, the newest events are the ones missing; check "covered".',
    "Text payloads (idm-core lines) need -q '/payload co \"...\"'; JSON payloads use field paths. co ignores case.",
    'A field filter misses large events the tenant split into two text entries; the field_filter_split warning shows the "or /payload co" form that catches them.',
  ],
  seeAlso: [
    "plog tail",
    "plog help filters",
    "plog help sources",
    "plog help time",
    "plog help output",
  ],
  milestone: "M4",
};
