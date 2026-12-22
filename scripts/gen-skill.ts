/**
 * Writes the generated half of skills/plog (ADR 0013, ADR 0026), as part of `pnpm build`:
 *  - references/commands.md from the command specs, references/filters.md and paic-facts.md from
 *    the help topics, so the skill and the help can't disagree;
 *  - plog's version and the digest of all files in SKILL.md's front matter.
 * A test fails when the files in the repo aren't what this writes.
 *
 *   tsx scripts/gen-skill.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { tree } from "../src/commands/index";
import { digestOf, readFiles } from "../src/core/skill";
import { sharedOptions } from "../src/help/shared";
import type { CommandSpec, OptionSpec } from "../src/help/spec";
import { findTopic } from "../src/help/topics";
import { VERSION } from "../src/version";

export const SKILL_DIR = join(import.meta.dirname, "..", "skills", "plog");

const NOTE = "<!-- Written by scripts/gen-skill.ts from plog's own help. Don't edit. -->";

function option(o: OptionSpec): string {
  const facts = [
    o.choices ? `One of ${o.choices.join(", ")}.` : "",
    o.required === true ? "Required." : o.required ? `Required ${o.required}.` : "",
    o.default === null || o.default === undefined ? "" : `Default: ${o.default}.`,
  ].filter(Boolean);
  return `- \`${o.flags}\`: ${[o.description, ...facts].join(" ")}`;
}

function command(spec: CommandSpec): string {
  const examples = spec.examples.filter((e) => (e.level ?? 1) === 1);
  return [
    `## plog ${spec.path.join(" ")}`,
    "",
    `${spec.description ?? `${spec.summary[0]?.toUpperCase()}${spec.summary.slice(1)}.`}`,
    "",
    "```sh",
    spec.usage,
    "```",
    "",
    ...(spec.options.length ? [...spec.options.map(option), ""] : []),
    "```sh",
    ...examples.flatMap((e) => [`# ${e.comment}`, e.cmd]),
    "```",
    "",
  ].join("\n");
}

function commandsPage(): string {
  const specs = tree
    .flatMap((n) => (n.kind === "group" ? n.children : [n]))
    .filter((s) => s.path[0] !== "help");
  return [
    "# Commands",
    "",
    NOTE,
    "",
    "`plog <command> -h` prints the same with the output and exit codes; `-hhh` adds every field.",
    "",
    ...specs.map((s) => `- \`plog ${s.path.join(" ")}\`: ${s.summary}`),
    "",
    `Every command also takes ${sharedOptions.map((o) => `\`${o.flags}\``).join(", ")}.`,
    "",
    ...specs.map(command),
  ].join("\n");
}

function topicsPage(title: string, names: readonly string[]): string {
  const parts = names.map((name) => {
    const topic = findTopic(name);
    if (!topic?.body) throw new Error(`no help topic ${name}`);
    return `## ${name}: ${topic.summary}\n\n\`\`\`text\n${topic.body}\n\`\`\`\n`;
  });
  return `# ${title}\n\n${NOTE}\n\n${parts.join("\n")}`;
}

/** Every file of the skill as it should be, given the files written by hand. */
export function skillFiles(current: ReadonlyMap<string, string>): Map<string, string> {
  const files = new Map(current);
  files.set("references/commands.md", `${commandsPage().trimEnd()}\n`);
  files.set("references/filters.md", topicsPage("Sources and filters", ["sources", "filters"]));
  files.set(
    "references/paic-facts.md",
    topicsPage("PAIC log facts", ["time", "rate-limits", "output", "exit-codes"]),
  );
  const set = (key: string, value: string) => {
    const line = new RegExp(`^( *${key}:).*$`, "m");
    const text = files.get("SKILL.md") ?? "";
    if (!line.test(text)) throw new Error(`SKILL.md has no ${key} in its front matter`);
    files.set("SKILL.md", text.replace(line, `$1 "${value}"`));
  };
  set("plog-version", VERSION);
  set("plog-digest", digestOf(files));
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const current = readFiles(SKILL_DIR);
  let written = 0;
  for (const [path, text] of skillFiles(current)) {
    if (current.get(path) === text) continue;
    const file = join(SKILL_DIR, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    written++;
  }
  console.log(
    `skills/plog: ${written ? `${written} file${written === 1 ? "" : "s"} written` : "up to date"}`,
  );
}
