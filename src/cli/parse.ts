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
    if (e instanceof CommanderError) throw pctlName(e, spec, argv) ?? fromCommander(e, name);
    throw e;
  }
  if (!parsed) throw new Error(`${name}: commander did not call the action`);
  return parsed;
}

/** A word as the shell would need it: quoted when it holds anything beyond plain characters. */
export function shellWord(word: string): string {
  return /^[\w./:@%+=,-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/**
 * argv as a command line, with the values of secret options replaced by their placeholder
 * (`--log-api-secret <secret>`), so a suggested command never repeats a secret.
 */
function commandLine(spec: CommandSpec, argv: readonly string[]): string {
  const secrets = new Map<string, string>();
  for (const o of spec.options) {
    if (!o.secret) continue;
    const placeholder = o.flags.match(/<[^>]+>/)?.[0] ?? "<secret>";
    for (const f of o.flags.split(/[ ,]+/).filter((w) => w.startsWith("-"))) {
      secrets.set(f, placeholder);
    }
  }
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i] as string;
    const [flag, inline] = word.split(/=(.*)/s);
    const placeholder = secrets.get(flag as string);
    if (placeholder && inline !== undefined) words.push(`${flag}=${placeholder}`);
    else if (placeholder) {
      words.push(word);
      if (i + 1 < argv.length) {
        words.push(placeholder);
        i++;
      }
    } else words.push(shellWord(word));
  }
  return [`plog ${spec.path.join(" ")}`, ...words].join(" ");
}

/**
 * An unknown option that is pctl's name for one of plog's, or one plog dropped. The suggested
 * command fixes every pctl name on the line at once, not only the one commander stopped at.
 */
function pctlName(
  e: CommanderError,
  spec: CommandSpec,
  argv: readonly string[],
): UsageError | undefined {
  const names = spec.pctlNames;
  if (e.code !== "commander.unknownOption" || !names) return undefined;
  const typed = e.message.match(/unknown option '([^']+)'/)?.[1]?.split("=")[0];
  const first = typed ? names[typed] : undefined;
  if (!typed || !first) return undefined;
  const fixed: string[] = [];
  const whys: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i] as string;
    const [flag = word, inline] = word.split(/=(.*)/s);
    const known = names[flag];
    if (!known) {
      fixed.push(word);
      continue;
    }
    if (!whys.includes(known.why)) whys.push(known.why);
    const takesValue = inline === undefined && i + 1 < argv.length && !argv[i + 1]?.startsWith("-");
    if (known.plog) {
      const convert = (v: string) =>
        known.values?.[v] ?? (known.unit && /^\d+$/.test(v) ? `${v}${known.unit}` : v);
      if (inline !== undefined) fixed.push(`${known.plog}=${convert(inline)}`);
      else if (takesValue && (known.values || known.unit)) {
        fixed.push(known.plog, convert(argv[++i] as string));
      } else fixed.push(known.plog);
    } else if (takesValue) i++;
  }
  return new UsageError({
    message: first.plog
      ? `unknown option '${typed}': that's pctl's name; plog calls it ${first.plog}.`
      : `pctl's ${typed} isn't in plog.`,
    why: whys.map((w) => `${w}.`).join(" "),
    tries: [commandLine(spec, fixed)],
  });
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
