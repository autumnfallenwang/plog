import type { ExitCode } from "../core/exit";
import type { Io, SharedValues } from "../core/io";

/**
 * One spec per command is the single source of `-h`, `-hh`, `-hhh`, `--help --json`,
 * `plog help`, the skill's commands reference and the README table (ADR 0014).
 */

export type OptionType =
  | "boolean"
  | "string"
  | "list"
  | "integer"
  | "duration"
  | "timestamp"
  | "path"
  | "url"
  | "json"
  | "choice";

export interface OptionSpec {
  /** commander-style flags: `-c, --source <list>`, `--strict`, `--no-validate`. */
  flags: string;
  /** Full sentences; ends with a period. */
  description: string;
  type: OptionType;
  choices?: readonly string[];
  /**
   * Shown as "Default: …". `null` means there is none; it must still be stated (the help lint
   * checks every value option says what happens without it). Boolean flags leave it out.
   */
  default?: string | number | null;
  /** `true`, or a phrase for a conditional requirement ("with --to, unless --since"). */
  required?: boolean | string;
  /** The option becomes part of the request: the tenant does the filtering (ADR 0008). */
  tenantSide?: boolean;
  /** Its value is a secret: never repeated in a message, even in a suggested command. */
  secret?: boolean;
}

/**
 * An option pctl had under another name, or didn't carry over. A pctl user who types it gets
 * plog's name and the corrected command instead of a bare "unknown option".
 */
export interface PctlName {
  /** plog's flag for it; leave out when plog dropped the option. */
  plog?: string;
  /** Why plog's name differs, or why the option is gone. One sentence, no final period. */
  why: string;
  /** pctl's values that plog spells differently: `-l 1` → `--level error`. */
  values?: Readonly<Record<string, string>>;
  /** A unit to add to a bare number: `--days 7` → `--since 7d`. */
  unit?: string;
}

export interface ArgSpec {
  name: string;
  description: string;
  required: boolean;
  variadic?: boolean;
}

export interface ExampleSpec {
  /** What the example does, shown as a `#` comment above it. */
  comment: string;
  /** The command line; starts with `plog`, may start with `VAR=value`. */
  cmd: string;
  /** 1 (default): shown from `-h` up. 3: only at `-hhh` and in `--help --json`. */
  level?: 1 | 3;
}

export interface OutputSpec {
  stdout: string;
  files?: string;
  /** The full field reference, shown at `-hhh`. */
  fields?: ReadonlyArray<{ name: string; description: string }>;
}

export interface EnvSpec {
  name: string;
  description: string;
  /** How it combines with options and the profile file, for example "Overridden by --home." */
  precedence: string;
}

export interface RunContext {
  io: Io;
  /** Positional arguments, in the order of `args`. */
  args: readonly string[];
  /** The command's own options, as parsed (camelCase keys). */
  opts: Readonly<Record<string, unknown>>;
  shared: SharedValues;
  spec: CommandSpec;
}

export type Section = "setup" | "logs" | "analysis" | "help";

export interface CommandSpec {
  kind: "command";
  /** Words after `plog`: `["conn", "add"]`. */
  path: readonly string[];
  /** Lower case, no final period: what the command does. */
  summary: string;
  description?: string;
  /** Starts with `plog <path>`. */
  usage: string;
  /** Which credential the command needs, shown as `Needs: …`. */
  needs: string;
  args: readonly ArgSpec[];
  options: readonly OptionSpec[];
  env?: readonly EnvSpec[];
  examples: readonly ExampleSpec[];
  output: OutputSpec;
  exitCodes: ReadonlyArray<readonly [ExitCode, string]>;
  notes?: readonly string[];
  /** Other commands (`plog tail`) and topics (`plog help filters`). */
  seeAlso: readonly string[];
  /** Top-level commands only: where `plog --help` lists it. */
  section?: Section;
  /** While the command isn't built: the milestone that builds it (docs/plan.md). */
  milestone?: string;
  /** pctl's option names that plog renamed or dropped, keyed by pctl's flag (`-c`, `--days`). */
  pctlNames?: Readonly<Record<string, PctlName>>;
  run?: (ctx: RunContext) => Promise<ExitCode>;
}

export interface GroupSpec {
  kind: "group";
  path: readonly string[];
  summary: string;
  description?: string;
  section: Section;
  children: readonly CommandSpec[];
  seeAlso?: readonly string[];
}

export type NodeSpec = CommandSpec | GroupSpec;

export interface TopicSpec {
  name: string;
  summary: string;
  /** The text. Missing while the topic isn't written yet. */
  body?: string;
  /** While `body` is missing: the milestone that writes it. */
  milestone?: string;
}

export interface ParsedFlags {
  short: string | undefined;
  long: string;
  /** The value placeholder (`list` in `<list>`), if the option takes a value. */
  value: string | undefined;
  negated: boolean;
}

const FLAGS = /^(?:(-[A-Za-z]),\s*)?(--[a-z][a-z0-9-]*)(?:\s+<([a-z][a-z0-9.-]*)>)?$/;

/** Splits `-c, --source <list>` into its parts; undefined if the flags don't follow the pattern. */
export function parseFlags(flags: string): ParsedFlags | undefined {
  const m = FLAGS.exec(flags);
  if (!m?.[2]) return undefined;
  return { short: m[1], long: m[2], value: m[3], negated: m[2].startsWith("--no-") };
}
