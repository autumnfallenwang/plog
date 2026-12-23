import { LATE } from "../core/time";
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
import { sourceOption } from "./log-options";
import { runTrace } from "./trace-actions";

export const trace: CommandSpec = {
  kind: "command",
  path: ["trace"],
  section: "analysis",
  summary: "follow one transaction across AM and IDM as a timeline",
  description:
    'Answers "what happened to this request": every event of a transaction, and of the requests that belong to the same journey, in one ordered timeline. Steps, results, requests and problems get their own lines; the debug lines between them are counted.',
  usage:
    "plog trace (<conn> | --in <path>) <txid> (--since <dur> | --from <ts> --to <ts>) [--exact] [--top <n>]",
  needs: "log API key (nothing with --in)",
  args: [
    optionalConn,
    {
      name: "txid",
      description:
        "Transaction id: the x-forgerock-transactionid header of a response, or a txid from patterns.",
      required: false,
    },
  ],
  options: [
    inOption,
    ...windowOptions,
    {
      flags: "--exact",
      description:
        "Only this id. By default plog searches for its root, which also finds what AM asked of IDM and the journey's other requests.",
      type: "boolean",
    },
    {
      ...sourceOption,
      required: undefined,
      default: "every AM and IDM source",
    },
    {
      flags: "--top <n>",
      description: "Lines of the timeline to show; timeline.txt has every line.",
      type: "integer",
      default: 40,
    },
    outOption("trace", "events.jsonl, idm-core.jsonl and timeline.txt"),
    ...runOptions,
  ],
  env: [logSecretEnv],
  examples: [
    {
      comment: "A failed login, from the id in its response header",
      cmd: "plog trace prod 11111111-2222-4333-8444-555555555555-request-3/0 --since 2h",
    },
    {
      comment: "A known time: narrower is faster",
      cmd: "plog trace prod 11111111-2222-4333-8444-555555555555 --from 2026-12-16T11:10:00Z --to 2026-12-16T11:20:00Z",
    },
    {
      comment: "From a file tail wrote, without asking the tenant",
      cmd: "plog trace --in live.jsonl 11111111-2222-4333-8444-555555555555",
    },
  ],
  output: {
    stdout: "one JSON summary: how each journey ended, problems, and the timeline",
    files:
      "<out>/events.jsonl and idm-core.jsonl, the events exactly as sent (not with --in); <out>/timeline.txt, a line for every event",
    fields: [
      ...commonFields,
      { name: "root, ids", description: "the id searched for, and how many ids share it" },
      { name: "by_source", description: "events for each source" },
      { name: "milliseconds", description: "from the first event to the last" },
      { name: "journeys", description: "{at, journey, result, reason} of each journey that ended" },
      {
        name: "problems",
        description:
          "up to 5 patterns: messages with an exception (cause), answers with a 5xx, failed record changes and syncs, then the most frequent warnings and errors",
      },
      { name: "more_problems", description: "how many more there are, if any" },
      { name: "timeline", description: "lines of time (UTC), source, what happened" },
      { name: "left_out", description: "how many telling lines didn't fit" },
      { name: "next", description: "commands worth running next, with the window filled in" },
      { name: "files", description: "{events, timeline}" },
    ],
  },
  exitCodes: analysisExitCodes,
  notes: [
    "The root of <id>/0/1 is <id>; of <uuid>-request-3 and <uuid>-3 it is <uuid>, which the same browser's next requests share.",
    "idm-core's text lines have no transaction field; plog finds the ones that mention the id. Their stack traces don't, and neither do the errors of a failed script: after a 5xx from IDM, next has the idm-core search for that moment. What it finds can belong to another request of the same second.",
    "A narrow window is much faster: looking through a day of idm-core for an id can take the tenant a minute or more; -c without idm-core skips that.",
    `Nothing found usually means the window: the id must be within it, events arrive late (${LATE}), and the tenant keeps 30 days.`,
  ],
  seeAlso: ["plog patterns", "plog changes", "plog search", "plog help sources"],
  run: runTrace,
};
