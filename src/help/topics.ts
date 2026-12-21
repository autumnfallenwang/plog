import type { TopicSpec } from "./spec";

const exitCodes = `Every plog command uses the same exit codes. Exit 0 also covers "nothing found" and
"partial result": read the JSON summary (truncated, covered, warnings), not just the code.

  0  done            The command finished. search: also when 0 events matched or the result was
                     truncated (check "truncated" and "covered"). tail: stopped by --duration or
                     Ctrl-C. token validate: also for an expired token (read "valid").
  1  other failure   Something unexpected: a bug, or output that couldn't be written (disk full,
                     no permission). The message says what; run again with -v for more.
  2  usage           The command can't run as typed: an unknown option, profile or source; a
                     missing or conflicting option; a time without a zone; a profile without the
                     credential the command needs. The error shows the corrected command.
  3  authentication  The tenant refused the credentials. Check them: plog conn validate <conn>
  4  API error       The tenant kept failing after retries (server errors, timeouts, rate limits).
                     search and tail keep the events they got in the file; try again later, or
                     with a smaller window.
  5  truncated       Only with search --strict: the result was cut short. The error gives the
                     span covered and how to narrow the search.

Why 0 for a truncated result: agent harnesses keep little of a failing command's output, so a
partial result with its summary is worth more than a failure. Use --strict when a script must
treat a partial result as a failure.`;

/** `plog help <topic>`. A topic is written in the milestone that builds what it describes. */
export const topics: readonly TopicSpec[] = [
  {
    name: "sources",
    summary: "every log source: what it holds, JSON or text payloads, typical noise",
    milestone: "M4",
  },
  {
    name: "filters",
    summary:
      "_queryFilter on PAIC logs: operators, the leading /, case-insensitive co, text vs JSON payloads, split entries",
    milestone: "M4",
  },
  {
    name: "time",
    summary: "--since, --from/--to with a zone, UTC, 24-hour splitting, 30-day retention, lag",
    milestone: "M4",
  },
  {
    name: "output",
    summary: "the JSON summary field by field, the files, masking",
    milestone: "M4",
  },
  { name: "exit-codes", summary: "what each exit code means and what to do", body: exitCodes },
  {
    name: "rate-limits",
    summary: "60 requests a minute per environment, shared by every reader; pacing; one tail",
    milestone: "M4",
  },
  {
    name: "config",
    summary: "plog's folder, profiles, secret variables, log key vs service account",
    milestone: "M3",
  },
  {
    name: "agents",
    summary: "how coding agents should use plog, and plog skill install",
    milestone: "M6",
  },
];

export function findTopic(name: string): TopicSpec | undefined {
  return topics.find((t) => t.name === name);
}
