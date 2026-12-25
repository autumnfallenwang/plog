import { ExitCode } from "../core/exit";
import { logSecretEnv } from "../help/shared";
import type { CommandSpec } from "../help/spec";
import { runFeed } from "./feed-actions";
import { connArg, levelOption, queryOption, sourceOption } from "./log-options";

export const feed: CommandSpec = {
  kind: "command",
  path: ["feed"],
  section: "logs",
  summary: "a complete, resumable stream of the original events, for log engines",
  description:
    "Searches the tenant a set lag behind live, again and again, and writes each event once, exactly as the tenant sent it: into rotating files a shipper reads (Filebeat, Grafana Alloy, the OpenTelemetry Collector), or on stdout. A state file lets it stop and start again without losing or repeating events. Unlike tail, it misses nothing the tenant stores; the price is a couple of minutes' delay.",
  usage:
    "plog feed <conn> -c <source[,source]> [-q <filter>] [--level <name>] (-o <dir> | --stdout) [--from <ts>] [--lag <dur>] [--overlap <dur>] [--every <dur>] [--max-rate <n>] [--rotate <size>] [--duration <dur>]",
  needs: "log API key",
  args: [connArg],
  options: [
    sourceOption,
    queryOption,
    levelOption,
    {
      flags: "-o, --out <dir>",
      description: "Folder for the event files (feed-<UTC time>.jsonl) and the state file.",
      type: "path",
      default: "./plog-out/<conn>-feed/",
    },
    {
      flags: "--stdout",
      description:
        "Write the events on stdout instead of files, for a shipper reading a pipe. Give --state too.",
      type: "boolean",
    },
    {
      flags: "--state <file>",
      description: "Where the feed keeps its place.",
      type: "path",
      default: "<out>/feed-state.json",
    },
    {
      flags: "--from <ts>",
      description:
        "Start here (ISO 8601 with a zone) instead of now; only for a first run, within the 30-day retention.",
      type: "timestamp",
      default: "now minus the lag",
    },
    {
      flags: "--lag <dur>",
      description: "How far behind live to stay, so late-stored events are in by then.",
      type: "duration",
      default: "2m",
    },
    {
      flags: "--overlap <dur>",
      description:
        "How much of the last window to read again, for stragglers; never from before the start.",
      type: "duration",
      default: "30s",
    },
    {
      flags: "--every <dur>",
      description: "How often to read.",
      type: "duration",
      default: "1m",
    },
    {
      flags: "--max-rate <n>",
      description:
        "At most n requests a minute (the 60 are shared with every other reader of the environment).",
      type: "integer",
      default: 20,
    },
    {
      flags: "--rotate <size>",
      description: "Start a new file past this size: 100MB, 1GB.",
      type: "string",
      default: "100MB",
    },
    {
      flags: "--duration <dur>",
      description:
        "Stop after this long, once the read in progress is done (a busy source can take a minute or two more).",
      type: "duration",
      default: "until Ctrl-C",
    },
  ],
  env: [logSecretEnv],
  examples: [
    {
      comment: "Feed AM and environment changes into files a shipper reads (run it as a service)",
      cmd: "plog feed prod -c am-everything,environment-access -o /var/lib/plog/prod",
    },
    {
      comment:
        "A busy source: keep warnings and errors (idm-core logs thousands of lines a minute)",
      cmd: "plog feed prod -c idm-core --level warn -o /var/lib/plog/prod-idm",
    },
    {
      comment: "Backfill the last day first, then keep going",
      cmd: "plog feed dev -c am-everything --from 2026-12-20T00:00:00Z -o ./feed",
    },
    {
      comment: "Events on stdout for a shipper reading a pipe",
      cmd: "plog feed dev -c am-access --stdout --state ./am-access.state.json",
      level: 3,
    },
  ],
  output: {
    stdout:
      "one JSON summary when it stops (with --stdout, the events instead, and the summary goes to stderr); a progress line a minute goes to stderr, also while it catches up",
    files:
      "<out>/feed-<UTC time>.jsonl, one event per line exactly as the tenant sent it, a new file past --rotate; <out>/feed-state.json",
    fields: [
      { name: "command, conn, sources", description: "what was run" },
      { name: "filters", description: "{query, level}: what the tenant was asked for" },
      {
        name: "from, to",
        description: "the span written, UTC: where it started and the cursor it stopped at",
      },
      { name: "events", description: "events written" },
      {
        name: "repeats_skipped",
        description: "events read again in the overlap and not written twice",
      },
      { name: "pages, requests", description: "pages read and HTTP requests made" },
      {
        name: "rate_limit_waits, cap_waits",
        description: "pauses for the shared rate limit, and for --max-rate",
      },
      {
        name: "behind_max_seconds",
        description: "the furthest the cursor fell behind now − lag (volume or --max-rate)",
      },
      { name: "errors", description: "API and network errors survived" },
      { name: "stopped_by", description: "duration, interrupt (Ctrl-C) or errors" },
      { name: "files, state", description: "the event files written, and the state file" },
    ],
  },
  exitCodes: [
    [ExitCode.Done, "stopped by --duration or Ctrl-C"],
    [ExitCode.Failure, "other failure, for example a file can't be written"],
    [
      ExitCode.Usage,
      "usage: bad options, unknown profile or source, a state file for other sources or filters",
    ],
    [ExitCode.Auth, "the tenant refused the log key"],
    [ExitCode.Api, "gave up after 5 minutes of API errors (the state is saved: run it again)"],
  ],
  notes: [
    "feed is complete but a couple of minutes behind; tail is live but can miss events the tenant stores late. For a log engine, use feed.",
    "Each run continues from the state file; to start over, delete it or use another folder. A state file for other sources or filters is refused.",
    "It spends at most --max-rate requests a minute. A busy source needs more (idm-core: thousands of lines a minute, a request per 1,000): the feed then falls behind and says by how much. Narrow it with --level or -q.",
    "The files hold the original events; a shipper adds the fields an engine wants (see: plog ship).",
  ],
  seeAlso: ["plog ship", "plog tail", "plog search", "plog help rate-limits"],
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
  },
  run: runFeed,
};
