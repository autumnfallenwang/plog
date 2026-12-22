import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { carrySkill, readFiles } from "../../src/core/skill";
import { run } from "../helpers";

/** What a single program does differently: its skill is inside (ADR 0031). */

const REPO = join(import.meta.dirname, "..", "..");
const files = readFiles(join(REPO, "skills", "plog"));
let root = "";
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "plog-single-"));
  mkdirSync(join(root, "home"));
  carrySkill(Object.fromEntries(files));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const plog = (line: string) =>
  run(line.split(" "), {}, {}, { cwd: root, homedir: join(root, "home") });

describe("the single programs", () => {
  it("carry every file of the skill", () => {
    const source = readFileSync(join(REPO, "src", "single.ts"), "utf8");
    const imported = new Map(
      [...source.matchAll(/^import (\w+) from "\.\.\/skills\/plog\/(.+)" with/gm)].map((m) => [
        m[2],
        m[1],
      ]),
    );
    expect([...imported.keys()].sort()).toEqual([...files.keys()].sort());
    for (const [path, name] of imported) expect(source).toContain(`  "${path}": ${name},\n`);
  });

  it("install it as files", async () => {
    const r = await plog("skill install");
    expect(r.code, r.err).toBe(0);
    for (const folder of [".claude", ".agents"]) {
      expect(readFiles(join(root, folder, "skills", "plog"))).toEqual(files);
    }
    const again = JSON.parse((await plog("skill install")).out);
    expect(again.skills.map((s: { action: string }) => s.action)).toEqual([
      "unchanged",
      "unchanged",
    ]);
    expect((await plog("skill show")).out).toBe(files.get("SKILL.md"));
  });

  it.each([
    ["skill install --global --link", "plog skill install --global"],
    ["skill show --path", "plog skill show"],
  ])("have no folder to point to: %s", async (line, instead) => {
    const r = await plog(line);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/needs plog from npm/);
    expect(r.err).toContain(instead);
  });
});
