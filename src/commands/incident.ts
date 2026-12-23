import { logSecretEnv } from "../help/shared";
import type { CommandSpec } from "../help/spec";
import {
  analysisExitCodes,
  commonFields,
  inOption,
  optionalConn,
  outOption,
  runOptions,
  windowOptions,
} from "./analysis-options";
import { runIncident } from "./incident-actions";

export const incident: CommandSpec = {
  kind: "command",
  path: ["incident"],
  section: "analysis",
  summary: "report on an outage: logins, changes and restarts before it, new errors",
  description:
    'Answers "what happened" in one run: when logins stopped and worked again, what was changed and restarted from 2 hours before, which errors are new, and in what order. Gives facts and their order, never a cause; each finding names the command that shows its events. Also writes a Markdown report.',
  usage:
    "plog incident (<conn> | --in <path>) (--since <dur> | --from <ts> --to <ts>) [--before <dur>] [-o <dir>]",
  needs: "log API key (nothing with --in)",
  args: [optionalConn],
  options: [
    inOption,
    ...windowOptions,
    {
      flags: "--before <dur>",
      description:
        "Also read this much before the window: changes that came first, and errors that were already there.",
      type: "duration",
      default: "2h",
    },
    {
      flags: "--top <n>",
      description:
        "Timeline lines to print: logins, restarts and changes first, then new errors, those with an exception and the frequent ones first. report.md has up to 200.",
      type: "integer",
      default: 30,
    },
    outOption("incident", "report.md and the events"),
    ...runOptions.map((x) =>
      x.flags.startsWith("--max-events")
        ? {
            ...x,
            description:
              'Read at most n events of each kind (logins, AM errors, IDM errors, 5xx, changes). Of too many errors, those around the start of an outage are read whole and the others as a sample; the summary then says "truncated", and a finding what is a sample.',
            default: 20_000,
          }
        : x,
    ),
  ],
  env: [logSecretEnv],
  examples: [
    {
      comment: "Nobody could log in between 11 and 12: what happened?",
      cmd: "plog incident prod --from 2026-12-16T11:00:00Z --to 2026-12-16T12:00:00Z",
    },
    {
      comment: "Something broke in the last hour, maybe after yesterday's change",
      cmd: "plog incident dev --since 1h --before 24h",
    },
    {
      comment: "Between two marks of a test",
      cmd: "plog incident dev --from mark:step-3 --to mark:step-3-done",
    },
    {
      comment: "From events saved earlier",
      cmd: "plog incident --in plog-out/outage",
      level: 3,
    },
  ],
  output: {
    stdout: "one JSON summary: findings, logins, outages, and a short timeline",
    files:
      "<out>/report.md; the events exactly as sent (not with --in): logins.jsonl, am-errors.jsonl and idm-errors.jsonl (and -before.jsonl of each), idm-5xx.jsonl, changes.jsonl, idm-ready.jsonl",
    fields: [
      ...commonFields,
      { name: "before", description: "{from, to}: the time the window is compared with" },
      {
        name: "findings",
        description: "{finding, see}: one fact each, and the command that shows its events",
      },
      { name: "logins", description: "{window, before}: completed journeys by result" },
      {
        name: "outages",
        description:
          "{from, to, failed}: from the last successful login to the next one; to is null if there was none",
      },
      { name: "changes", description: "config, ESV and restart changes, from --before on" },
      { name: "error_patterns", description: "{all, new}: new ones weren't there before" },
      {
        name: "timeline",
        description:
          "<month-day time>  <what>, oldest first: the --top lines that matter most; the last one says what is left out",
      },
      { name: "files", description: "{report, events}" },
    ],
  },
  exitCodes: analysisExitCodes,
  notes: [
    "An outage is a stretch without a SUCCESSFUL journey of 10 minutes or more in which 3 or more failed, too many to be chance at this tenant's failure rate. Quiet nights don't count.",
    "The last change before a failure is only the last one before it. Check it with the command next to it before blaming it.",
    "Without a success before it, an outage may have begun earlier: use a longer --before.",
    "It reads the logins first. All errors from 5 minutes before the last good login to 10 minutes after the first failure are read; of the others a sample when there are too many. An error that came once, away from the outage, can be missing then: plog search finds it.",
    "About 8 requests for a window of a few hours, more where there are many errors (one for each 1,000).",
  ],
  seeAlso: ["plog stats", "plog changes", "plog patterns", "plog trace", "plog watch"],
  run: runIncident,
};
