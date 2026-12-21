import { Command, CommanderError, Option } from "commander";
import { UsageError } from "../core/exit";
import type { CommandSpec } from "../help/spec";

export interface Parsed {
  args: string[];
  opts: Record<string, unknown>;
}

/** Parses one command's own arguments and options with commander, built from its spec. */
export function parseCommand(spec: CommandSpec, argv: readonly string[]): Parsed {
  const name = `plog ${spec.path.join(" ")}`;
  const cmd = new Command(name)
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {}, outputError: () => {} })
    .helpOption(false)
    .allowUnknownOption(false)
    .allowExcessArguments(false);
  for (const a of spec.args) {
    const v = a.variadic ? "..." : "";
    cmd.argument(a.required ? `<${a.name}${v}>` : `[${a.name}${v}]`, a.description);
  }
  for (const o of spec.options) {
    const opt = new Option(o.flags, o.description);
    if (o.choices) opt.choices([...o.choices]);
    cmd.addOption(opt);
  }
  let parsed: Parsed | undefined;
  cmd.action((...values: unknown[]) => {
    const positional = values.slice(0, spec.args.length).flat();
    parsed = {
      args: positional.filter((v): v is string => typeof v === "string"),
      opts: cmd.opts(),
    };
  });
  try {
    cmd.parse([...argv], { from: "user" });
  } catch (e) {
    if (e instanceof CommanderError) throw fromCommander(e, name);
    throw e;
  }
  if (!parsed) throw new Error(`${name}: commander did not call the action`);
  return parsed;
}

/** Turns commander's message into a plog usage error that points at the command's help. */
function fromCommander(e: CommanderError, name: string): UsageError {
  const [first = e.message, ...more] = e.message.replace(/^error: /, "").split("\n");
  const hint = more.join(" ").trim();
  return new UsageError({
    message: `${first.replace(/\.$/, "")}${hint ? ` ${hint.toLowerCase()}` : ""}.`,
    tries: [`${name} -h`],
  });
}
