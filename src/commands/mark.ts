import { ExitCode } from "../core/exit";
import { LATE } from "../core/time";
import type { CommandSpec } from "../help/spec";
import { runMark } from "./mark-actions";

export const mark: CommandSpec = {
  kind: "command",
  path: ["mark"],
  section: "logs",
  summary: "name this moment, to use as --from or --to later",
  description:
    "Notes the time under a label, so a question about one step of a test needs no clock: every --from and --to takes mark:<label>. Asks no tenant.",
  usage: "plog mark <label>",
  needs: "nothing",
  args: [
    {
      name: "label",
      description: "A name for this moment, in quotes if it has spaces.",
      required: true,
    },
  ],
  options: [],
  env: [
    {
      name: "PLOG_MARKS",
      description: "The file that holds the marks, for plog mark and for --from and --to.",
      precedence: "Used instead of ./plog-out/marks.jsonl.",
    },
  ],
  examples: [
    { comment: "Before a step of a test", cmd: 'plog mark "step 3"' },
    { comment: "After it", cmd: "plog mark step-3-done" },
    {
      comment: "Again, for a repeated test (the latest mark of a name counts)",
      cmd: "plog mark start",
    },
  ],
  output: {
    stdout: "one JSON object: the mark and how to use it",
    files: "./plog-out/marks.jsonl (or $PLOG_MARKS), one mark per line",
    fields: [
      { name: "label, at", description: "the name, and the time in UTC" },
      { name: "was", description: "the time the same label had before, if any" },
      { name: "use", description: "the option that starts a window here" },
      { name: "file", description: "where it was written" },
    ],
  },
  exitCodes: [
    [ExitCode.Done, "written"],
    [ExitCode.Failure, "the file can't be written"],
    [ExitCode.Usage, "usage: no label, or one longer than a line"],
  ],
  notes: [
    "Then: plog patterns dev -c am-core --level error --from mark:step-3 --to mark:step-3-done. In --from and --to a label with spaces can be written with dashes instead.",
    `The time is this machine's. Events reach the API late (${LATE}), so ask about the end of a step 3 minutes after it.`,
    "Marks belong to the working folder; set PLOG_MARKS to share them between folders.",
  ],
  seeAlso: ["plog watch", "plog patterns", "plog incident", "plog help time"],
  run: runMark,
};
