import { exitMeaning } from "../core/exit";
import type { HomeChoice } from "../core/home";
import { sharedEnv, sharedGroups } from "./shared";
import type {
  CommandSpec,
  EnvSpec,
  GroupSpec,
  NodeSpec,
  OptionSpec,
  Section,
  TopicSpec,
} from "./spec";
import { parseFlags } from "./spec";

/** Fixed, so help output (and its snapshots) is the same in every terminal and on every OS. */
export const WIDTH = 100;

/** One left column for all the shared option groups, so they line up. */
const SHARED_LEFT = Math.max(
  ...sharedGroups.flatMap((g) => g.options.map((o) => optionLeftOf(o.flags).length)),
);

export type HelpLevel = 1 | 2 | 3;

/** Word-wraps `text` to `width`; continuation lines get `indent` spaces. */
export function wrap(text: string, width: number, indent = 0): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const pad = lines.length === 0 ? 0 : indent;
    if (line && pad + line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line || lines.length === 0) lines.push(line);
  return lines.map((l, i) => (i === 0 ? l : " ".repeat(indent) + l));
}

/** Two columns: `left` padded to a shared width, `right` wrapped beside it. */
function table(
  rows: ReadonlyArray<readonly [string, string]>,
  indent = 2,
  maxLeft = 30,
  /** Use this left-column width instead of measuring, so several tables line up. */
  fixedLeft?: number,
): string[] {
  const leftWidth = fixedLeft ?? Math.min(Math.max(0, ...rows.map(([l]) => l.length)), maxLeft);
  const col = indent + leftWidth + 2;
  const out: string[] = [];
  for (const [left, right] of rows) {
    const body = wrap(right, WIDTH - col);
    const head = " ".repeat(indent) + left;
    if (left.length > leftWidth) {
      out.push(head);
      for (const l of body) out.push(" ".repeat(col) + l);
    } else {
      out.push(head.padEnd(col) + (body[0] ?? ""));
      for (const l of body.slice(1)) out.push(" ".repeat(col) + l);
    }
  }
  return out;
}

function optionLeft(o: OptionSpec): string {
  return optionLeftOf(o.flags);
}

function optionLeftOf(flags: string): string {
  const f = parseFlags(flags);
  if (!f) return flags;
  return `${f.short ? `${f.short}, ` : "    "}${f.long}${f.value ? ` <${f.value}>` : ""}`;
}

function optionRight(o: OptionSpec): string {
  const parts = [o.description];
  if (o.choices) parts.push(`Values: ${o.choices.join(" | ")}.`);
  const tags: string[] = [];
  if (o.default !== undefined && o.default !== null) tags.push(`[default: ${o.default}]`);
  if (o.required === true) tags.push("[required]");
  else if (typeof o.required === "string") tags.push(`[required: ${o.required}]`);
  if (o.tenantSide) tags.push("[filtered on the tenant]");
  return [...parts, ...tags].join(" ");
}

function optionRows(options: readonly OptionSpec[], indent = 2, fixedLeft?: number): string[] {
  return table(
    options.map((o) => [optionLeft(o), optionRight(o)] as const),
    indent,
    30,
    fixedLeft,
  );
}

function section(title: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : ["", title, ...lines];
}

function paragraph(text: string): string[] {
  return wrap(text, WIDTH - 2, 2).map((l, i) => (i === 0 ? `  ${l}` : l));
}

function cmdName(node: NodeSpec): string {
  return `plog ${node.path.join(" ")}`;
}

/** The first milestone among a node's unbuilt commands, if any are unbuilt. */
function pendingMilestone(node: NodeSpec): string | undefined {
  if (node.kind === "command") return node.milestone;
  const pending = node.children.map((c) => c.milestone).filter((m): m is string => Boolean(m));
  return pending.length === node.children.length ? pending.sort()[0] : undefined;
}

function envRows(env: readonly EnvSpec[]): string[] {
  return table(
    env.map((e) => [e.name, `${e.description} ${e.precedence}`] as const),
    2,
    32,
  );
}

function exampleLines(spec: CommandSpec, level: HelpLevel): string[] {
  const shown = spec.examples.filter((e) => level === 3 || (e.level ?? 1) === 1);
  return shown.flatMap((e) => [`  # ${e.comment}`, `  ${e.cmd}`]);
}

export function renderCommandHelp(spec: CommandSpec, level: HelpLevel): string {
  const lines: string[] = [`${cmdName(spec)}: ${spec.summary}`, `Needs: ${spec.needs}`];
  if (spec.milestone) lines.push(`Status: not built yet (milestone ${spec.milestone})`);

  lines.push(
    ...section(
      "USAGE",
      wrap(spec.usage, WIDTH - 2, 4).map((l, i) => (i ? l : `  ${l}`)),
    ),
  );
  if (spec.description) lines.push(...section("DESCRIPTION", paragraph(spec.description)));
  lines.push(
    ...section(
      "ARGUMENTS",
      table(
        spec.args.map(
          (a) =>
            [
              `<${a.name}${a.variadic ? "..." : ""}>`,
              `${a.description}${a.required ? " [required]" : ""}`,
            ] as const,
        ),
      ),
    ),
  );
  lines.push(
    ...section(
      "OPTIONS",
      spec.options.length ? optionRows(spec.options) : ["  none besides the shared ones (see -hh)"],
    ),
  );
  if (level >= 2) {
    lines.push(
      ...section(
        "SHARED OPTIONS",
        sharedGroups.flatMap((g) => [`  ${g.name}`, ...optionRows(g.options, 4, SHARED_LEFT)]),
      ),
    );
  }
  if (level >= 3) {
    lines.push(...section("ENVIRONMENT", envRows([...(spec.env ?? []), ...sharedEnv])));
  }
  lines.push(...section("EXAMPLES", exampleLines(spec, level)));
  const out: Array<readonly [string, string]> = [["stdout:", spec.output.stdout]];
  if (spec.output.files) out.push(["files:", spec.output.files]);
  lines.push(...section("OUTPUT", table(out)));
  if (level >= 3 && spec.output.fields) {
    lines.push(
      ...section(
        "OUTPUT FIELDS",
        table(spec.output.fields.map((f) => [f.name, f.description] as const)),
      ),
    );
  }
  lines.push(
    ...section(
      "EXIT CODES",
      table(spec.exitCodes.map(([code, when]) => [String(code), when] as const)),
    ),
  );
  if (spec.notes?.length) {
    lines.push(
      ...section(
        "NOTES",
        spec.notes.flatMap((n) => wrap(`- ${n}`, WIDTH - 2, 4).map((l, i) => (i ? l : `  ${l}`))),
      ),
    );
  }
  lines.push(...section("SEE ALSO", [`  ${spec.seeAlso.join(", ")}`]));
  if (level < 3) {
    const name = cmdName(spec);
    lines.push(
      "",
      level === 1
        ? `More: ${name} -hh (shared options), -hhh (everything), --help --json`
        : `More: ${name} -hhh (environment variables, every output field), --help --json`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function renderGroupHelp(group: GroupSpec): string {
  const name = cmdName(group);
  const lines = [`${name}: ${group.summary}`];
  lines.push(...section("USAGE", [`  ${name} <command> [options]`]));
  if (group.description) lines.push(...section("DESCRIPTION", paragraph(group.description)));
  lines.push(
    ...section(
      "COMMANDS",
      table(group.children.map((c) => [c.path[c.path.length - 1] ?? "", summaryWithStatus(c)])),
    ),
  );
  lines.push(
    ...section(
      "EXAMPLES",
      group.children.flatMap((c) => {
        const e = c.examples[0];
        return e ? [`  # ${e.comment}`, `  ${e.cmd}`] : [];
      }),
    ),
  );
  lines.push(
    ...section("SEE ALSO", [`  ${[`${name} <command> -h`, ...(group.seeAlso ?? [])].join(", ")}`]),
  );
  return `${lines.join("\n")}\n`;
}

function summaryWithStatus(node: NodeSpec): string {
  const m = pendingMilestone(node);
  return m ? `${node.summary} [not built yet: ${m}]` : node.summary;
}

const SECTION_TITLES: Record<Section, string> = {
  setup: "SETUP",
  logs: "LOGS",
  analysis: "ANALYSIS",
  help: "HELP",
};

export function renderRootHelp(
  nodes: readonly NodeSpec[],
  topicList: readonly TopicSpec[],
  version: string,
  home: HomeChoice,
  /** Folders that hold the agent skill, as shown to the user. */
  skills: readonly string[],
): string {
  const lines = [
    `plog ${version}: PingOne Advanced Identity Cloud (PAIC) logs, for coding agents and people`,
    "Read-only: plog never changes a tenant.",
  ];
  lines.push(...section("USAGE", ["  plog <command> [options]"]));
  const nameWidth = Math.max(...nodes.map((n) => n.path.join(" ").length));
  for (const key of Object.keys(SECTION_TITLES) as Section[]) {
    const inSection = nodes.filter((n) => n.section === key);
    lines.push(
      ...section(
        SECTION_TITLES[key],
        table(
          inSection.map((n) => [n.path.join(" "), summaryWithStatus(n)] as const),
          2,
          30,
          nameWidth,
        ),
      ),
    );
  }
  lines.push(
    ...section("START HERE", [
      "  plog conn add dev --platform https://openam-<tenant>.id.forgerock.io --log-api-key <key-id> --log-api-secret <secret>",
      "  plog conn validate dev",
      "  plog search dev -c am-core --level error --since 30m",
    ]),
  );
  lines.push(
    ...section(
      "TOPICS (plog help <topic>)",
      table(
        topicList.map(
          (t) =>
            [
              t.name,
              t.body ? t.summary : `${t.summary} [not written yet: ${t.milestone}]`,
            ] as const,
        ),
      ),
    ),
  );
  lines.push(
    ...section(
      "HELP LEVELS",
      table([
        ["plog <command> -h", "the command: usage, options, examples, output, exit codes, notes"],
        ["plog <command> -hh", "also the shared options"],
        ["plog <command> -hhh", "also environment variables, every output field, every example"],
        ["plog <command> --help --json", "everything, as JSON"],
      ]),
    ),
  );
  const from = home.from === "default" ? "default" : `from ${home.from}`;
  lines.push(
    "",
    `Version ${version}. Home: ${home.dir} (${from}).`,
    `Agent skill: ${skills.length ? `in ${skills.join(", ")}` : "not installed here (plog skill install)"}.`,
  );
  return `${lines.join("\n")}\n`;
}

export function renderTopic(topic: TopicSpec): string {
  const head = `plog help ${topic.name}: ${topic.summary}`;
  const body =
    topic.body ??
    `Not written yet: it comes in milestone ${topic.milestone} (docs/plan.md), with the code it describes.`;
  return `${head}\n\n${body}\n`;
}

/* ---------- JSON (`--help --json`) ---------- */

function optionJson(o: OptionSpec) {
  const f = parseFlags(o.flags);
  return {
    flags: o.flags,
    short: f?.short ?? null,
    long: f?.long ?? null,
    value: f?.value ?? null,
    type: o.type,
    choices: o.choices ?? null,
    default: o.default ?? null,
    required: o.required ?? false,
    tenantSide: o.tenantSide ?? false,
    description: o.description,
  };
}

function sharedJson() {
  return sharedGroups.map((g) => ({ group: g.name, options: g.options.map(optionJson) }));
}

export function commandJson(spec: CommandSpec, withShared = true) {
  return {
    command: cmdName(spec),
    summary: spec.summary,
    description: spec.description ?? null,
    status: spec.milestone ? `not built yet (milestone ${spec.milestone})` : "built",
    needs: spec.needs,
    usage: spec.usage,
    arguments: spec.args.map((a) => ({
      name: a.name,
      description: a.description,
      required: a.required,
      variadic: a.variadic ?? false,
    })),
    options: spec.options.map(optionJson),
    ...(withShared ? { sharedOptions: sharedJson() } : {}),
    environment: [...(spec.env ?? []), ...sharedEnv],
    examples: spec.examples.map((e) => ({ comment: e.comment, cmd: e.cmd })),
    output: spec.output,
    exitCodes: spec.exitCodes.map(([code, when]) => ({ code, meaning: exitMeaning[code], when })),
    notes: spec.notes ?? [],
    seeAlso: spec.seeAlso,
  };
}

export function groupJson(group: GroupSpec) {
  return {
    command: cmdName(group),
    summary: group.summary,
    description: group.description ?? null,
    commands: group.children.map((c) => commandJson(c, false)),
    sharedOptions: sharedJson(),
  };
}

export function rootJson(
  nodes: readonly NodeSpec[],
  topicList: readonly TopicSpec[],
  version: string,
) {
  return {
    plog: version,
    readOnly: true,
    commands: nodes.flatMap((n) =>
      n.kind === "group" ? n.children.map((c) => commandJson(c, false)) : [commandJson(n, false)],
    ),
    sharedOptions: sharedJson(),
    environment: sharedEnv,
    exitCodes: Object.entries(exitMeaning).map(([code, meaning]) => ({
      code: Number(code),
      meaning,
    })),
    topics: topicList.map((t) => ({
      name: t.name,
      summary: t.summary,
      status: t.body ? "written" : `not written yet (milestone ${t.milestone})`,
    })),
  };
}

export function topicJson(topic: TopicSpec) {
  return {
    topic: topic.name,
    summary: topic.summary,
    status: topic.body ? "written" : `not written yet (milestone ${topic.milestone})`,
    body: topic.body ?? null,
  };
}
