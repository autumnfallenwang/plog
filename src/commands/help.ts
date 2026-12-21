import { ExitCode } from "../core/exit";
import type { CommandSpec } from "../help/spec";
import { topics } from "../help/topics";

/** `plog help`: documented here; main.ts runs it, because it needs the whole command tree. */
export const help: CommandSpec = {
  kind: "command",
  path: ["help"],
  section: "help",
  summary: "explain a topic or a command",
  usage: "plog help [<topic> | <command>]",
  needs: "nothing",
  args: [
    {
      name: "topic",
      description: `A topic (${topics.map((t) => t.name).join(", ")}) or a command (search, conn add, …). Without one: every command and topic.`,
      required: false,
      variadic: true,
    },
  ],
  options: [],
  examples: [
    { comment: "How to write filters for PAIC logs", cmd: "plog help filters" },
    { comment: "Same as plog conn add -h", cmd: "plog help conn add" },
    { comment: "Every command and topic", cmd: "plog help" },
    {
      comment: "A command's full reference: environment variables, every output field",
      cmd: "plog help search -hhh",
      level: 3,
    },
  ],
  output: { stdout: "the topic, or the command's help, as text" },
  exitCodes: [
    [ExitCode.Done, "shown"],
    [ExitCode.Failure, "other failure"],
    [ExitCode.Usage, "usage: unknown topic or command (the list is shown)"],
  ],
  seeAlso: ["plog --help"],
};
