import { describe, expect, it } from "vitest";
import { splitCommandLine } from "../../src/cli/argv";
import { allCommands } from "../../src/commands/index";
import type { CommandSpec } from "../../src/help/spec";
import { run } from "../helpers";

/** Profile names examples may use: generic, never a real environment (ADR 0014). */
const GENERIC_PROFILES = new Set(["dev", "staging", "prod", "sandbox"]);

const examples = allCommands().flatMap((spec) =>
  spec.examples.map((e) => [`${spec.path.join(" ")}: ${e.cmd}`, spec, e.cmd] as const),
);

describe("every help example runs with the real parser", () => {
  it.each(examples)("%s", async (_, spec, cmd) => {
    const words = splitCommandLine(cmd);
    while (words[0] && /^[A-Z_][A-Z0-9_]*=/.test(words[0])) words.shift();
    expect(words[0]).toBe("plog");

    let parsedFor: CommandSpec | undefined;
    let args: readonly string[] = [];
    const r = await run(
      words.slice(1),
      {},
      {
        dryRun: true,
        onParsed: (s, p) => {
          parsedFor = s;
          args = p.args;
        },
      },
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);

    if (spec.path[0] === "help") return; // prints help, parses nothing
    expect(parsedFor).toBe(spec);
    const profile = spec.args[0]?.name === "conn" || spec.args[0]?.name === "name";
    // The analysis commands read a saved file instead of a profile with --in.
    if (profile && !cmd.includes(" --in ")) expect(GENERIC_PROFILES).toContain(args[0]);
  });
});
