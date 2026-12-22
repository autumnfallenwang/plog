import { type Preprocessed, preprocess } from "./cli/argv";
import { type Parsed, parseCommand } from "./cli/parse";
import { children, tree } from "./commands/index";
import { ExitCode, formatError, PlogError, UsageError } from "./core/exit";
import { chooseHome } from "./core/home";
import type { Io } from "./core/io";
import { installedSkills, shownDir, staleSkillWarnings } from "./core/skill";
import { closest } from "./core/suggest";
import {
  commandJson,
  groupJson,
  type HelpLevel,
  renderCommandHelp,
  renderGroupHelp,
  renderRootHelp,
  renderTopic,
  rootJson,
  topicJson,
} from "./help/render";
import type { CommandSpec, NodeSpec } from "./help/spec";
import { findTopic, topics } from "./help/topics";
import { VERSION } from "./version";

export interface MainOptions {
  /** Parse and resolve, but don't run commands (help still prints). Used to check examples. */
  dryRun?: boolean;
  /** Called with each parsed command in a dry run. */
  onParsed?: (spec: CommandSpec, parsed: Parsed) => void;
}

/** Runs plog with `argv` (without `node` and the script) and returns the exit code. */
export async function main(
  argv: readonly string[],
  io: Io,
  options: MainOptions = {},
): Promise<ExitCode> {
  let verbose = false;
  try {
    const pre = preprocess(argv);
    verbose = pre.shared.verbose;
    if (pre.version) {
      io.out(`${VERSION}\n`);
      return ExitCode.Done;
    }
    const { node, rest } = resolve(pre.rest);

    if (node?.kind === "command" && node.path[0] === "help") {
      return helpCommand(node, rest, pre, io);
    }
    if (pre.helpLevel > 0) return showHelp(node, pre, io);
    if (!node) {
      if (rest.length === 0) return showHelp(undefined, pre, io);
      throw optionBeforeCommand(rest[0] as string);
    }
    if (node.kind === "group") {
      if (rest.length === 0) return showHelp(node, pre, io);
      throw new UsageError({
        message: `${name(node)} needs a command before its options.`,
        tries: node.children.slice(0, 2).map((c) => c.examples[0]?.cmd ?? name(c)),
      });
    }

    const parsed = parseCommand(node, rest);
    if (options.dryRun) {
      options.onParsed?.(node, parsed);
      return ExitCode.Done;
    }
    if (!node.run) throw notBuilt(node);
    if (verbose && node.path[0] !== "skill") {
      for (const w of staleSkillWarnings(io)) io.err(`warning: ${w}\n`);
    }
    return await node.run({ io, ...parsed, shared: pre.shared, spec: node });
  } catch (e) {
    if (e instanceof PlogError) {
      io.err(formatError(e));
      return e.exitCode;
    }
    const message = e instanceof Error ? e.message : String(e);
    io.err(`error: ${message}\n  This is a bug in plog. Run again with -v for details.\n`);
    if (verbose && e instanceof Error && e.stack) io.err(`${e.stack}\n`);
    return ExitCode.Failure;
  }
}

function name(node: NodeSpec | undefined): string {
  return node ? `plog ${node.path.join(" ")}` : "plog";
}

/** Walks command words (`conn add`) from the start of argv; the rest belongs to the command. */
function resolve(argv: readonly string[]): { node: NodeSpec | undefined; rest: string[] } {
  let node: NodeSpec | undefined;
  let i = 0;
  for (; i < argv.length; i++) {
    const word = argv[i] as string;
    if (word.startsWith("-") || node?.kind === "command") break;
    const next = children(node).find((c) => c.path[c.path.length - 1] === word);
    if (!next) throw unknownCommand(node, word);
    node = next;
  }
  return { node, rest: argv.slice(i) };
}

function unknownCommand(parent: NodeSpec | undefined, word: string): UsageError {
  const names = children(parent).map((c) => c.path[c.path.length - 1] as string);
  const guess = closest(word, names);
  const where = parent ? ` for ${name(parent)}` : "";
  if (!parent && findTopic(word)) {
    return new UsageError({
      message: `'${word}' is a help topic, not a command.`,
      tries: [`plog help ${word}`],
    });
  }
  return new UsageError({
    message: `unknown command '${word}'${where}${guess ? ` (did you mean ${guess}?)` : ""}.`,
    why: `Commands: ${names.join(", ")}.`,
    tries: [guess ? `${name(parent)} ${guess} -h` : `${name(parent)} --help`],
  });
}

function optionBeforeCommand(token: string): UsageError {
  if (token === "--json") {
    return new UsageError({
      message: "--json goes with a help flag.",
      why: "It prints a command's help spec as JSON.",
      tries: ["plog --help --json", "plog search --help --json"],
    });
  }
  return new UsageError({
    message: `'${token}' comes before a command.`,
    why: "Put the command first; its options follow it.",
    tries: ["plog --help"],
  });
}

function notBuilt(spec: CommandSpec): PlogError {
  return new PlogError(ExitCode.Failure, {
    message: `${name(spec)} is not built yet.`,
    why: `It comes in milestone ${spec.milestone ?? "?"} (docs/plan.md in the plog repo); its help already describes it.`,
    tries: [`${name(spec)} -h`],
  });
}

function showHelp(node: NodeSpec | undefined, pre: Preprocessed, io: Io): ExitCode {
  const level: HelpLevel = pre.helpLevel === 0 ? 1 : pre.helpLevel;
  if (pre.json) {
    const json = !node
      ? rootJson(tree, topics, VERSION)
      : node.kind === "group"
        ? groupJson(node)
        : commandJson(node);
    io.out(`${JSON.stringify(json, null, 2)}\n`);
  } else if (!node) {
    const skills = installedSkills(io).map((s) => shownDir(io, s.dir));
    io.out(renderRootHelp(tree, topics, VERSION, chooseHome(pre.shared, io.env), skills));
  } else if (node.kind === "group") {
    io.out(renderGroupHelp(node));
  } else {
    io.out(renderCommandHelp(node, level));
  }
  return ExitCode.Done;
}

/** `plog help`, `plog help <topic>`, `plog help <command words>`. */
function helpCommand(self: CommandSpec, rest: string[], pre: Preprocessed, io: Io): ExitCode {
  const option = rest.find((t) => t.startsWith("-"));
  if (option) {
    throw new UsageError({
      message: `plog help has no option '${option}'.`,
      tries: ["plog help -h"],
    });
  }
  if (rest.length === 0) return showHelp(pre.helpLevel > 0 ? self : undefined, pre, io);

  const topic = rest.length === 1 ? findTopic(rest[0] as string) : undefined;
  if (topic) {
    io.out(pre.json ? `${JSON.stringify(topicJson(topic), null, 2)}\n` : renderTopic(topic));
    return ExitCode.Done;
  }
  try {
    const { node, rest: extra } = resolve(rest);
    if (node && extra.length === 0) return showHelp(node, pre, io);
  } catch {
    // fall through to the error below, which lists topics as well as commands
  }
  const word = rest.join(" ");
  const guess = closest(word, [...topics.map((t) => t.name), ...tree.map((n) => n.path.join(" "))]);
  throw new UsageError({
    message: `no help topic or command '${word}'${guess ? ` (did you mean ${guess}?)` : ""}.`,
    why: `Topics: ${topics.map((t) => t.name).join(", ")}.`,
    tries: [guess ? `plog help ${guess}` : "plog help"],
  });
}
