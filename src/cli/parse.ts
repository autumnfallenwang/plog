import { Command, CommanderError, Option } from "commander";
import { UsageError } from "../core/exit";
import { type CommandSpec, type OptionSpec, parseFlags } from "../help/spec";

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
    if (!(e instanceof CommanderError)) throw e;
    throw noMask(e, spec, argv) ?? pctlName(e, spec, argv) ?? fromCommander(e, name);
  }
  givenTwice(spec, argv);
  if (!parsed) throw new Error(`${name}: commander did not call the action`);
  return parsed;
}

/** One piece of a command line: an option with its value, or any other word as it is. */
interface Piece {
  words: string[];
  /** The option's spec, when it is one of the command's that takes a value. */
  option?: OptionSpec;
  value?: string;
}

/** argv in pieces, read the way commander does: an option that needs a value takes the next word. */
function pieces(spec: CommandSpec, argv: readonly string[]): Piece[] {
  const byFlag = new Map<string, OptionSpec>();
  for (const o of spec.options) {
    const f = parseFlags(o.flags);
    if (!f?.value) continue;
    byFlag.set(f.long, o);
    if (f.short) byFlag.set(f.short, o);
  }
  const out: Piece[] = [];
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i] as string;
    if (word === "--") {
      out.push(...argv.slice(i).map((w) => ({ words: [w] })));
      break;
    }
    const eq = word.startsWith("--") ? word.indexOf("=") : -1;
    const short = /^-[A-Za-z]./.test(word) ? word.slice(0, 2) : undefined;
    const option = byFlag.get(eq === -1 ? word : word.slice(0, eq));
    if (option && eq !== -1) out.push({ words: [word], option, value: word.slice(eq + 1) });
    else if (option && i + 1 < argv.length) {
      const value = argv[++i] as string;
      out.push({ words: [word, value], option, value });
    } else if (short && byFlag.has(short)) {
      out.push({ words: [word], option: byFlag.get(short), value: word.slice(2) });
    } else out.push({ words: [word] });
  }
  return out;
}

/**
 * The same option twice: commander keeps the last value and drops the others without a word, so
 * `-c am-core -c idm-core` would search idm-core alone.
 */
function givenTwice(spec: CommandSpec, argv: readonly string[]): void {
  const options = pieces(spec, argv).flatMap((p) => (p.option ? [p] : []));
  const first = options.find((p, i) => options.findIndex((x) => x.option === p.option) !== i);
  if (!first?.option) return;
  const { option } = first;
  const given = options.filter((p) => p.option === option);
  const lines = [0, -1].map((n) => commandLine(spec, once(spec, argv, n)));
  throw new UsageError({
    message: `${parseFlags(option.flags)?.long} is given ${given.length === 2 ? "twice" : `${given.length} times`}.`,
    why: "Only one of them would count, and plog won't drop the others without saying so.",
    tries: [...new Set(lines)],
  });
}

/**
 * argv with each option once: lists and filters put together, of anything else the first value (0)
 * or the last one (-1).
 */
function once(spec: CommandSpec, argv: readonly string[], keep: number): string[] {
  const all = pieces(spec, argv);
  const done = new Set<OptionSpec>();
  return all.flatMap((p) => {
    const same = all.filter((x) => p.option && x.option === p.option);
    if (!p.option || same.length < 2) return p.words;
    if (done.has(p.option)) return [];
    done.add(p.option);
    const values = [...new Set(same.map((x) => x.value as string))];
    const word = p.words[0] as string;
    const flag = word.startsWith("--") ? word.replace(/=.*/s, "") : word.slice(0, 2);
    return [flag, together(p.option, values) ?? (values.at(keep) as string)];
  });
}

/** Several values as one, where that is what was meant: a list, or a filter with every part. */
function together(o: OptionSpec, values: readonly string[]): string | undefined {
  if (values.length === 1) return values[0];
  if (o.type === "list") {
    return [...new Set(values.flatMap((v) => v.split(",").map((x) => x.trim())))]
      .filter(Boolean)
      .join(",");
  }
  if (parseFlags(o.flags)?.value === "filter") return values.map((v) => `(${v})`).join(" and ");
  return undefined;
}

/** --no-mask, until 0.1.0-rc.2 the way to plain output, which is the default now (ADR 0032). */
function noMask(
  e: CommanderError,
  spec: CommandSpec,
  argv: readonly string[],
): UsageError | undefined {
  const known = spec.options.some((o) => o.flags === "--mask");
  if (e.code !== "commander.unknownOption" || !known || !argv.includes("--no-mask"))
    return undefined;
  if (!e.message.includes("'--no-mask'")) return undefined;
  return new UsageError({
    message: "there is no --no-mask: plog prints values as the tenant sent them.",
    why: "Leave it out; --mask hides tokens, passwords, cookies and emails.",
    tries: [
      commandLine(
        spec,
        argv.filter((w) => w !== "--no-mask"),
      ),
    ],
  });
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
  const has = (flag: string) => argv.some((w) => w === flag || w.startsWith(`${flag}=`));
  const isList = (plog: string) =>
    spec.options.some((o) => o.type === "list" && parseFlags(o.flags)?.long === plog);
  // plog's own option on the line wins over pctl's name for it (lists are put together below), and
  // there is one window: --days is left out next to --from with --to, and replaces one alone.
  const window = has("--from") && has("--to");
  const own = (plog: string) => (has(plog) && !isList(plog)) || (plog === "--since" && window);
  const lone = !window && Object.keys(names).some((n) => names[n]?.plog === "--since" && has(n));
  const fixed: string[] = [];
  const whys: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i] as string;
    if (lone && !has("--since") && /^--(from|to)(=|$)/.test(word)) {
      if (!word.includes("=")) i++;
      continue;
    }
    const [flag = word, inline] = word.split(/=(.*)/s);
    const known = names[flag];
    if (!known) {
      fixed.push(word);
      continue;
    }
    if (!whys.includes(known.why)) whys.push(known.why);
    const takesValue = inline === undefined && i + 1 < argv.length && !argv[i + 1]?.startsWith("-");
    if (known.plog && !own(known.plog)) {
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
    tries: [commandLine(spec, once(spec, fixed, -1))],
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
