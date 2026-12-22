import { ExitCode } from "../core/exit";
import { findSensitive } from "../core/sensitive";
import { sharedOptions } from "./shared";
import type { CommandSpec, GroupSpec, NodeSpec, OptionSpec, TopicSpec } from "./spec";
import { parseFlags } from "./spec";

/**
 * The help lint (ADR 0014, development.md "Tests"): every command explains itself fully and the
 * same way. Returns one line per problem; an empty list means the specs pass.
 */
export function lintSpecs(nodes: readonly NodeSpec[], topicList: readonly TopicSpec[]): string[] {
  const problems: string[] = [];
  const paths = new Set<string>();
  const walk = (n: NodeSpec) => {
    paths.add(n.path.join(" "));
    if (n.kind === "group") n.children.forEach(walk);
  };
  nodes.forEach(walk);
  const topicNames = new Set(topicList.map((t) => t.name));

  for (const node of nodes) {
    if (!node.section) problems.push(`${label(node)}: a top-level command needs a section`);
    if (node.kind === "group") lintGroup(node, problems);
    for (const cmd of node.kind === "group" ? node.children : [node]) {
      lintCommand(cmd, problems, paths, topicNames);
    }
  }
  for (const t of topicList) {
    if (!/^[a-z]+(-[a-z]+)*$/.test(t.name))
      problems.push(`topic ${t.name}: name must be kebab-case`);
    if (!t.summary) problems.push(`topic ${t.name}: no summary`);
    if (!t.body && !t.milestone) {
      problems.push(`topic ${t.name}: needs a body, or the milestone that writes it`);
    }
  }
  return problems;
}

function label(node: NodeSpec): string {
  return `plog ${node.path.join(" ")}`;
}

function lintSummary(node: NodeSpec, problems: string[]): void {
  const s = node.summary;
  if (!/^[a-z_]/.test(s)) problems.push(`${label(node)}: summary must start in lower case`);
  if (s.endsWith(".")) problems.push(`${label(node)}: summary must not end with a period`);
  if (s.length > 80) problems.push(`${label(node)}: summary over 80 characters`);
}

function lintGroup(group: GroupSpec, problems: string[]): void {
  lintSummary(group, problems);
  if (group.children.length === 0) problems.push(`${label(group)}: a group needs commands`);
}

function lintCommand(
  cmd: CommandSpec,
  problems: string[],
  paths: ReadonlySet<string>,
  topicNames: ReadonlySet<string>,
): void {
  const at = label(cmd);
  const p = (msg: string) => problems.push(`${at}: ${msg}`);
  lintSummary(cmd, problems);

  if (!cmd.usage.startsWith(at)) p(`usage must start with "${at}"`);
  if (!cmd.needs) p("needs: say which credential the command needs (or nothing)");
  if (!cmd.run && !cmd.milestone && cmd.path[0] !== "help") {
    p("needs a run function, or the milestone that builds it");
  }
  if (cmd.run && cmd.milestone) p("is built: drop its milestone");

  // pctl's names: each points at one of this command's options, and none is also plog's.
  const flags = new Set(
    cmd.options.flatMap((o) => o.flags.split(/[ ,]+/).filter((w) => w.startsWith("-"))),
  );
  for (const [name, known] of Object.entries(cmd.pctlNames ?? {})) {
    if (flags.has(name)) p(`pctl name ${name} is also one of plog's options`);
    if (known.plog && !flags.has(known.plog))
      p(`pctl name ${name} points at ${known.plog}, which isn't an option`);
    if (/\.$/.test(known.why)) p(`pctl name ${name}: why must not end with a period`);
  }

  // Examples: 3+ at the first level, each running this command, none naming a real tenant.
  const first = cmd.examples.filter((e) => (e.level ?? 1) === 1);
  if (first.length < 3) p(`needs 3 or more examples at -h (has ${first.length})`);
  const prefix = new RegExp(`^(?:[A-Z_][A-Z0-9_]*=\\S+\\s+)*${escapeRegExp(at)}(?:\\s|$)`);
  for (const e of cmd.examples) {
    if (!prefix.test(e.cmd)) p(`example doesn't run ${at}: ${e.cmd}`);
    if (!e.comment) p(`example without a comment: ${e.cmd}`);
    for (const f of findSensitive(e.cmd)) p(`example contains a ${f.kind}: ${f.excerpt}`);
  }

  // Options: described, typed, defaults stated, no clash with shared options or each other.
  const seen = new Set<string>();
  for (const s of sharedOptions) {
    const f = parseFlags(s.flags);
    if (f?.short) seen.add(f.short);
    if (f) seen.add(f.long);
  }
  for (const o of cmd.options) lintOption(o, (msg) => p(`option ${o.flags}: ${msg}`), seen);

  for (const a of cmd.args) {
    if (!/^[a-z]+$/.test(a.name)) p(`argument <${a.name}>: name must be a lower-case word`);
    if (!a.description.endsWith(".")) p(`argument <${a.name}>: description must end with a period`);
  }
  for (const e of cmd.env ?? []) {
    if (!e.precedence) p(`environment ${e.name}: say what it overrides or what overrides it`);
  }

  if (!cmd.output.stdout) p("output: say what stdout gets");
  const codes = cmd.exitCodes.map(([c]) => c);
  for (const required of [ExitCode.Done, ExitCode.Failure, ExitCode.Usage]) {
    if (!codes.includes(required)) p(`exit codes: missing ${required}`);
  }
  if (codes.some((c, i) => i > 0 && c <= (codes[i - 1] as number))) {
    p("exit codes: list each once, in order");
  }

  if (cmd.seeAlso.length === 0) p("see also: name at least one related command or topic");
  for (const ref of cmd.seeAlso) {
    const topic = /^plog help ([a-z-]+)$/.exec(ref);
    if (ref === "plog --help") continue;
    if (topic) {
      if (!topicNames.has(topic[1] as string)) p(`see also: no topic ${ref}`);
    } else if (!ref.startsWith("plog ") || !paths.has(ref.slice(5))) {
      p(`see also: no command ${ref}`);
    }
  }
}

function lintOption(o: OptionSpec, p: (msg: string) => void, seen: Set<string>): void {
  const f = parseFlags(o.flags);
  if (!f) {
    p("flags must look like '-c, --source <list>' or '--strict'");
    return;
  }
  for (const flag of [f.short, f.long]) {
    if (!flag) continue;
    if (seen.has(flag)) p(`${flag} is already used (by this command or a shared option)`);
    seen.add(flag);
  }
  if (!o.description.endsWith(".")) p("description must end with a period");
  if (o.type === "boolean") {
    if (f.value) p("a boolean flag takes no value");
    if (o.default !== undefined) p("a boolean flag has no default to state");
  } else {
    if (!f.value) p(`a ${o.type} option needs a <value> in its flags`);
    if (o.default === undefined) p("state the default (null when there is none)");
  }
  if (o.type === "choice" && !o.choices?.length) p("a choice option needs its choices");
  if (o.choices && o.type !== "choice") p("only choice options list choices");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
