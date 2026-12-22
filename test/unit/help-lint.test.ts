import { describe, expect, it } from "vitest";
import { tree } from "../../src/commands/index";
import { ExitCode } from "../../src/core/exit";
import { lintSpecs } from "../../src/help/lint";
import type { CommandSpec } from "../../src/help/spec";
import { topics } from "../../src/help/topics";

describe("help lint", () => {
  it("passes for every command, group and topic", () => {
    expect(lintSpecs(tree, topics)).toEqual([]);
  });

  const good: CommandSpec = {
    kind: "command",
    path: ["demo"],
    section: "logs",
    summary: "do a thing",
    usage: "plog demo <conn>",
    needs: "nothing",
    args: [{ name: "conn", description: "A profile.", required: true }],
    options: [
      {
        flags: "--level <name>",
        description: "A level.",
        type: "choice",
        choices: ["a"],
        default: "a",
      },
    ],
    examples: [
      { comment: "one", cmd: "plog demo dev" },
      { comment: "two", cmd: "plog demo prod --level a" },
      { comment: "three", cmd: "PLOG_X=1 plog demo dev" },
    ],
    output: { stdout: "a summary" },
    exitCodes: [
      [ExitCode.Done, "done"],
      [ExitCode.Failure, "failed"],
      [ExitCode.Usage, "usage"],
    ],
    seeAlso: ["plog help exit-codes"],
    milestone: "M9",
  };
  const lint = (patch: Partial<CommandSpec>) => lintSpecs([{ ...good, ...patch }], topics);

  it("accepts a well-formed spec", () => {
    expect(lint({})).toEqual([]);
  });

  it.each<[string, Partial<CommandSpec>, RegExp]>([
    ["too few examples", { examples: good.examples.slice(0, 2) }, /3 or more examples/],
    [
      "an example for another command",
      { examples: [...good.examples, { comment: "x", cmd: "plog other" }] },
      /doesn't run plog demo/,
    ],
    [
      "a real tenant host in an example",
      {
        examples: [
          ...good.examples,
          { comment: "x", cmd: ["plog demo https://openam-acme.id.", "forgerock.io"].join("") },
        ],
      },
      /tenant host/,
    ],
    [
      "an option without a stated default",
      { options: [{ flags: "--out <dir>", description: "Out.", type: "path" }] },
      /state the default/,
    ],
    [
      "an option clashing with a shared one",
      { options: [{ flags: "-v, --verbose", description: "Mine.", type: "boolean" }] },
      /already used/,
    ],
    [
      "a description without a period",
      { options: [{ flags: "--strict", description: "No period", type: "boolean" }] },
      /end with a period/,
    ],
    [
      "missing exit code 1",
      {
        exitCodes: [
          [ExitCode.Done, "done"],
          [ExitCode.Usage, "u"],
        ],
      },
      /missing 1/,
    ],
    ["a see-also that doesn't exist", { seeAlso: ["plog nothing"] }, /no command plog nothing/],
    ["an unknown topic", { seeAlso: ["plog help nothing"] }, /no topic/],
    ["a summary in sentence case", { summary: "Do a thing." }, /lower case/],
    ["no run and no milestone", { milestone: undefined }, /run function, or the milestone/],
    [
      "a pctl name pointing at no option",
      { pctlNames: { "--days": { plog: "--sinse", why: "renamed" } } },
      /points at --sinse, which isn't an option/,
    ],
  ])("catches %s", (_, patch, problem) => {
    expect(lint(patch).join("\n")).toMatch(problem);
  });
});
