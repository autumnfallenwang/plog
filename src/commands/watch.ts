import { ExitCode } from "../core/exit";
import { LATE } from "../core/time";
import { logSecretEnv } from "../help/shared";
import type { CommandSpec } from "../help/spec";
import { maskOption, optionalConn } from "./analysis-options";
import { runWatch } from "./watch-actions";

export const watch: CommandSpec = {
  kind: "command",
  path: ["watch"],
  section: "logs",
  summary: "follow a tenant live: a line per new error, change, restart, login failure",
  description:
    "For watching a test, a deployment or a restart without reading its log lines. Asks the tenant only for what it reports, prints a line when something happens, and with --until ends as soon as a condition is met. The events themselves go to a file.",
  usage:
    "plog watch (<conn> | --in <path>) [--until <condition>] [--duration <dur>] [-c <source[,source]>] [-q <filter>] [--level <name>] [--every <dur>] [--backfill] [--mask]",
  needs: "log API key (nothing with --in)",
  args: [optionalConn],
  options: [
    {
      flags: "--until <condition>",
      description:
        'End with exit 0 once this is met: "restart ready", "no SUCCESSFUL for 10m", "FAILED>5/1m", "errors>0", \'text "Connection refused"\'; join several with or (see NOTES).',
      type: "string",
      default: "none: until --duration or Ctrl-C",
    },
    {
      flags: "--duration <dur>",
      description: "Stop after this long: 10m, 2h. With --until, exit 1 if it wasn't met by then.",
      type: "duration",
      default: "until Ctrl-C",
    },
    {
      flags: "--in <path>",
      description:
        "Watch a file instead of a tenant, without a request: one that a running tail or watch still writes is followed; a finished one is played through by its own times.",
      type: "path",
      default: null,
    },
    {
      flags: "-c, --source <list>",
      description: "Log sources, comma-separated (see: plog help sources).",
      type: "list",
      default:
        "am-authentication, am-core, am-config, idm-core, idm-access, idm-config, environment-access",
    },
    {
      flags: "-q, --query <filter>",
      description:
        "A _queryFilter to use instead of watch's own; every event it lets through is then grouped into patterns (see: plog help filters).",
      type: "string",
      default: "what watch reports (see NOTES)",
      tenantSide: true,
    },
    {
      flags: "--level <name>",
      description:
        "Messages of this level and worse count, and give a NEW line for each new pattern. all asks the tenant for every event.",
      type: "choice",
      choices: ["error", "warn", "info", "debug", "all"],
      default: "error",
      tenantSide: true,
    },
    {
      flags: "--every <dur>",
      description: "How often to print a SUM line of what was counted; none when it was nothing.",
      type: "duration",
      default: "1m",
    },
    {
      flags: "--baseline <span>",
      description:
        "Read this much time before the start, so that NEW leaves out what was already going on.",
      type: "duration",
      default: "1h",
    },
    {
      flags: "--no-baseline",
      description: "Don't: every pattern is new the first time it is seen.",
      type: "boolean",
    },
    {
      flags: "--backfill",
      description:
        "When it ends, wait until late events have arrived (3 minutes), search the same span once more, write what tail missed to late.jsonl and count it in.",
      type: "boolean",
    },
    {
      flags: "-o, --out <dir>",
      description: "Folder for events.jsonl, watch.txt and watch.json.",
      type: "path",
      default: "./plog-out/<conn>-watch-<UTC time>/",
    },
    maskOption,
  ],
  env: [logSecretEnv],
  examples: [
    {
      comment: "Wait for a restart to finish, then go on (exit 1 after 30 minutes without it)",
      cmd: 'plog watch dev --until "restart ready" --duration 30m',
    },
    {
      comment: "Watch a test, and stop early when nobody can log in any more",
      cmd: 'plog watch dev --duration 1h --until "no SUCCESSFUL for 10m or FAILED>20/1m"',
    },
    {
      comment: "Read what another plog tail is recording, without polling the tenant again",
      cmd: "plog watch --in live.jsonl",
    },
    {
      comment: "Only AM errors and warnings, summed up every 5 minutes",
      cmd: "plog watch staging -c am-core --level warn --every 5m",
      level: 3,
    },
    {
      comment: "Wait for one message, then count in what tail missed",
      cmd: "plog watch dev --until 'text \"Connection refused\"' --duration 20m --backfill",
      level: 3,
    },
  ],
  output: {
    stdout:
      "one line per thing that happened, as it happens: <UTC time> <KIND> <text>. The JSON summary goes to stderr when it ends",
    files:
      "<out>/events.jsonl, the events exactly as sent (not with --in); watch.txt, every line, also the NEW ones stdout only counts; watch.json, the summary; late.jsonl with --backfill",
    fields: [
      { name: "command, conn or in, sources", description: "what was watched" },
      { name: "filters", description: "{query, level}: query is the whole filter used" },
      { name: "from, to", description: "the time watched, UTC" },
      { name: "until", description: "{condition, met, how}, with --until" },
      {
        name: "stopped_by",
        description: "condition, duration, interrupt (Ctrl-C), errors, or end of file",
      },
      { name: "events", description: "events seen" },
      {
        name: "counts",
        description:
          "{logins, errors, warnings, new_patterns, idm_5xx, changes, other}: logins by result, errors by source. A wrong password counts as a FAILED login only when the journey ends there",
      },
      {
        name: "logins_failing",
        description:
          "{from, to, failed}: stretches without a successful login; to is null if it hadn't ended",
      },
      {
        name: "polls, requests, rate_limit_waits, duplicates, errors, gaps",
        description: "as in plog tail (not with --in)",
      },
      {
        name: "backfill",
        description:
          "with --backfill, {events, skipped, stored, file, incomplete}, as in plog tail; otherwise null",
      },
      { name: "next", description: "commands worth running next, with the window filled in" },
      { name: "files", description: "{events, lines, summary}" },
    ],
  },
  exitCodes: [
    [ExitCode.Done, "the condition was met; without --until, stopped by --duration or Ctrl-C"],
    [ExitCode.Failure, "--until wasn't met; or another failure, such as a file it can't write"],
    [
      ExitCode.Usage,
      "usage: bad options, a condition plog doesn't know, unknown profile or source, no such file",
    ],
    [ExitCode.Auth, "the tenant refused the log key"],
    [ExitCode.Api, "gave up after repeated API errors (events so far are in the file)"],
  ],
  notes: [
    "KINDS: SUM counts since the last one; NEW an error pattern not seen in the hour before (at most 5 a minute, those with an exception first, then a line that counts the others; watch.txt has all of them); CHANGE a config or ESV write; RESTART one asked for, or an instance that came up; LOGINS no success for 10 minutes while others fail, and when it works again; GAP events may be missing; LATE what --backfill added; UNTIL or END the last line.",
    'CONDITIONS: restart ready (the first IDM and the first AM instance are up, after the last request to restart if one is seen); no <what> for <time>; <what>><n> or >=<n>, with /<time> for a rate; text "<words>" (in a message or an exception, any case). <what> is SUCCESSFUL or FAILED (logins), errors, warnings, new, 5xx (IDM\'s answers) or changes.',
    "Unless -q or --level all, the tenant is asked only for: messages of --level and worse, completed journeys, IDM 5xx answers, config changes, environment writes and restarts. events.jsonl holds those, not every event: plog tail records everything.",
    `Events arrive late (${LATE}), so no <what> for <time> is judged a minute late. A login that comes later still can end the wait too early.`,
    "A journey saved without a difference gets no CHANGE line. AM records journey saves as dsameuser; plog changes finds the person.",
    "It polls every 5 s, 12 of the 60 requests a minute every reader shares. If another plog tail or watch runs on the same profile, a warning names its file.",
  ],
  seeAlso: ["plog tail", "plog mark", "plog incident", "plog changes", "plog help rate-limits"],
  run: runWatch,
};
