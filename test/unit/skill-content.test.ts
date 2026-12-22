import { describe, expect, it } from "vitest";
import { SKILL_DIR, skillFiles } from "../../scripts/gen-skill";
import { splitCommandLine } from "../../src/cli/argv";
import { allCommands } from "../../src/commands/index";
import {
  bundledSkill,
  compareVersions,
  digestOf,
  frontMatter,
  readFiles,
} from "../../src/core/skill";
import { sharedOptions } from "../../src/help/shared";
import { parseFlags } from "../../src/help/spec";
import { findTopic, topics } from "../../src/help/topics";
import { VERSION } from "../../src/version";
import { run } from "../helpers";

/** The skill lint (ADR 0013): what the skill teaches is what the CLI does. */

const files = readFiles(SKILL_DIR);
const skill = files.get("SKILL.md") as string;
const byHand = ["SKILL.md", "references/recipes.md"];

describe("skills/plog", () => {
  it("is what scripts/gen-skill.ts writes (run pnpm build)", () => {
    for (const [path, text] of skillFiles(files)) {
      expect(files.get(path)?.replace(/\r\n/g, "\n"), path).toBe(text.replace(/\r\n/g, "\n"));
    }
    expect([...files.keys()].sort()).toEqual([
      "SKILL.md",
      "references/commands.md",
      "references/filters.md",
      "references/paic-facts.md",
      "references/recipes.md",
    ]);
  });

  it("follows the Agent Skills format and carries plog's version", () => {
    const front = frontMatter(skill);
    expect(front).toMatchObject({ name: "plog", version: VERSION, digest: digestOf(files) });
    expect(front?.description.length).toBeGreaterThan(100);
    expect(front?.description.length).toBeLessThanOrEqual(1024);
    expect(bundledSkill().dir).toBe(SKILL_DIR);
  });

  it("stays short: SKILL.md is read whole each time", () => {
    expect(skill.split("\n").length).toBeLessThanOrEqual(150);
  });

  it("points only at files it has, and at all of them", () => {
    const linked = [...skill.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1] as string);
    expect(new Set(linked)).toEqual(new Set([...files.keys()].filter((f) => f !== "SKILL.md")));
  });
});

/** Command lines in ```sh blocks, and `plog …` in running text. */
function commandLines(text: string): string[] {
  const blocks = [...text.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap((m) =>
    (m[1] as string).split("\n"),
  );
  const inline = [...text.replace(/```[\s\S]*?```/g, "").matchAll(/`([^`\n]+)`/g)].map(
    (m) => m[1] as string,
  );
  return [...blocks, ...inline]
    .map((l) => l.trim().replace(/\s+# .*$/, ""))
    .filter((l) => /^plog( |$)/.test(l));
}

const topicLines = (findTopic("agents")?.body ?? "")
  .split("\n")
  .flatMap((l) => /^ {2}(?:[^\s-].*? {2,})?(plog [a-z]+ .*?)(?: {3,}.*)?$/.exec(l)?.[1] ?? []);

const lines = [
  ...byHand.flatMap((f) => commandLines(files.get(f) as string).map((l) => [f, l] as const)),
  ...topicLines.map((l) => ["plog help agents", l] as const),
].filter(([, l]) => l !== "plog" && !l.startsWith("plog <command>"));

describe("every command the skill names is right", () => {
  it("finds the command lines", () => {
    expect(lines.length).toBeGreaterThan(50);
    expect(topicLines.length).toBeGreaterThan(8);
  });

  it.each(lines)("%s: %s", async (_, line) => {
    const words = splitCommandLine(line).slice(1);
    // A bare mention (`plog conn add`) names a command; anything longer must run as written.
    const named = allCommands().find((c) => c.path.join(" ") === words.join(" "));
    if (named) return;
    const r = await run(words, {}, { dryRun: true });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
  });

  it("names only options that exist", () => {
    const known = new Set(
      [...sharedOptions, ...allCommands().flatMap((c) => c.options)].flatMap((o) => {
        const f = parseFlags(o.flags);
        return [f?.short, f?.long];
      }),
    );
    for (const f of byHand) {
      for (const [, option] of (files.get(f) as string).matchAll(/`(--?[a-z][a-z-]*)`/g)) {
        expect(known, `${f} names ${option}`).toContain(option);
      }
    }
  });

  it("names every command built, and every topic is reachable from it", () => {
    const reference = files.get("references/commands.md") as string;
    for (const c of allCommands()) {
      if (c.path[0] !== "help") expect(reference).toContain(`\n## plog ${c.path.join(" ")}\n`);
    }
    expect(topics.every((t) => t.body)).toBe(true);
  });
});

describe("digest and versions", () => {
  it("the digest ignores line endings and itself, and sees any other change", () => {
    const crlf = new Map([...files].map(([p, t]) => [p, t.replace(/\n/g, "\r\n")]));
    expect(digestOf(crlf)).toBe(digestOf(files));
    const with_ = (path: string, text: string) => digestOf(new Map([...files, [path, text]]));
    expect(with_("SKILL.md", skill.replace(/plog-digest: .*/, "plog-digest: x"))).toBe(
      digestOf(files),
    );
    expect(with_("SKILL.md", `${skill} `)).not.toBe(digestOf(files));
    expect(with_("extra.md", "")).not.toBe(digestOf(files));
  });

  it("orders versions, a pre-release before its release", () => {
    const order = [
      "0.0.9",
      "0.1.0-dev",
      "0.1.0",
      "0.1.1-rc.2",
      "0.1.1-rc.10",
      "0.1.1",
      "0.10.0",
      "1.0.0",
    ];
    const shuffled = [...order].reverse().sort(compareVersions);
    expect(shuffled).toEqual(order);
    expect(compareVersions("0.1.0", "0.1.0")).toBe(0);
  });

  it("other front matter isn't plog's", () => {
    for (const text of ["", "no front matter", "---\nname: plog\n---\n", "---\n: [\n---\n"]) {
      expect(frontMatter(text)).toBeUndefined();
    }
  });
});
