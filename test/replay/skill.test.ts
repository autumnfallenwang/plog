import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bundledSkill, digestOf, readFiles, writeSkill } from "../../src/core/skill";
import { VERSION } from "../../src/version";
import { type RunResult, run } from "../helpers";

/** plog skill install, uninstall and show, in a temporary project and home folder (ADR 0026). */

let root = "";
let project = "";
let home = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "plog-skill-"));
  project = join(root, "project");
  home = join(root, "home");
  mkdirSync(project);
  mkdirSync(home);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

interface Reported {
  agent: string;
  action: string;
  dir: string;
  from?: string;
  to?: string;
}
type Result = RunResult & {
  // biome-ignore lint/suspicious/noExplicitAny: tests read summary fields freely
  json: any;
  actions: Record<string, string>;
};

async function plog(line: string, cwd = project): Promise<Result> {
  const r = await run(line.split(" "), {}, {}, { cwd, homedir: home });
  let json: { skills?: Reported[] } | undefined;
  try {
    json = JSON.parse(r.out);
  } catch {
    json = undefined;
  }
  const actions = Object.fromEntries((json?.skills ?? []).map((s) => [s.agent, s.action]));
  return { ...r, json, actions };
}

const claude = (at = project) => join(at, ".claude", "skills", "plog");
const codex = (at = project) => join(at, ".agents", "skills", "plog");
const isCurrent = (dir: string) => digestOf(readFiles(dir)) === bundledSkill().digest;
const slashes = (path: string) => path.replaceAll("\\", "/");

/** The skill as another version of plog would have installed it. */
function putVersion(dir: string, version: string, body = "Older words.\n"): void {
  const text = (digest: string) =>
    `---\nname: plog\ndescription: d\nmetadata:\n  plog-version: "${version}"\n  plog-digest: "${digest}"\n---\n${body}`;
  const digest = digestOf(new Map([["SKILL.md", text("")]]));
  writeSkill(dir, new Map([["SKILL.md", text(digest)]]));
}
const versionIn = (dir: string) =>
  /plog-version: "(.*)"/.exec(readFileSync(join(dir, "SKILL.md"), "utf8"))?.[1];
const edit = (dir: string) => writeFileSync(join(dir, "references", "mine.md"), "my notes\n");

describe("plog skill install", () => {
  it("installs for both agents in the current folder, and nothing in the home folder", async () => {
    const r = await plog("skill install");
    expect(r.code, r.err).toBe(0);
    expect(r.json).toMatchObject({ version: VERSION, scope: "project", warnings: [] });
    expect(r.json.skills.map((s: Reported) => [s.agent, s.action, slashes(s.dir)])).toEqual([
      ["claude", "installed", ".claude/skills/plog"],
      ["codex", "installed", ".agents/skills/plog"],
    ]);
    for (const dir of [claude(), codex()]) {
      expect(isCurrent(dir)).toBe(true);
      expect(lstatSync(dir).isSymbolicLink()).toBe(false);
    }
    // No half-written folder stays behind.
    expect(readdirSync(dirname(claude()))).toEqual(["plog"]);
    expect(readdirSync(home)).toEqual([]);
  });

  it.each([
    ["claude", claude, codex],
    ["codex", codex, claude],
  ] as const)("--for %s installs only that one", async (agent, mine, other) => {
    const r = await plog(`skill install --for ${agent}`);
    expect(r.actions).toEqual({ [agent]: "installed" });
    expect(existsSync(mine())).toBe(true);
    expect(existsSync(other())).toBe(false);
  });

  it("--global and -g install in the home folder, and leave the project alone", async () => {
    const r = await plog("skill install --global");
    expect(r.json.scope).toBe("global");
    expect(r.json.skills.map((s: Reported) => slashes(s.dir))).toEqual([
      "~/.claude/skills/plog",
      "~/.agents/skills/plog",
    ]);
    expect(isCurrent(claude(home)) && isCurrent(codex(home))).toBe(true);
    expect(readdirSync(project)).toEqual([]);
    expect((await plog("skill install -g")).actions).toEqual({
      claude: "unchanged",
      codex: "unchanged",
    });
  });

  it("updates an older skill without any option, and drops the files it no longer has", async () => {
    putVersion(claude(), "0.0.1");
    writeSkill(codex(), bundledSkill().files);
    const r = await plog("skill install");
    expect(r.actions).toEqual({ claude: "updated", codex: "unchanged" });
    expect(r.json.skills[0].from).toBe("0.0.1");
    expect(isCurrent(claude())).toBe(true);
  });

  it("changes nothing when one of the two was edited; --force replaces it", async () => {
    putVersion(claude(), "0.0.1");
    writeSkill(codex(), bundledSkill().files);
    edit(codex());
    const r = await plog("skill install");
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/\.agents.skills.plog was edited.*\n {2}Nothing was changed/);
    expect(r.err).toMatch(/try: {2}plog skill install --force/);
    expect(versionIn(claude())).toBe("0.0.1");
    expect(existsSync(join(codex(), "references", "mine.md"))).toBe(true);

    expect((await plog("skill install --force")).actions).toEqual({
      claude: "updated",
      codex: "updated",
    });
    expect(isCurrent(codex())).toBe(true);
  });

  it("doesn't put an older skill over a newer one, unless forced", async () => {
    putVersion(codex(home), "99.0.0");
    const r = await plog("skill install --for codex -g");
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/is from plog 99\.0\.0, newer than this/);
    expect(r.err).toMatch(/try: {2}plog skill install --for codex --global --force/);
    expect(versionIn(codex(home))).toBe("99.0.0");
    expect((await plog("skill install --for codex -g --force")).code).toBe(0);
    expect(isCurrent(codex(home))).toBe(true);
  });

  it.each(["folder", "file"])(
    "never touches a %s that isn't plog's skill, even with --force",
    async (kind) => {
      mkdirSync(dirname(claude()), { recursive: true });
      if (kind === "file") writeFileSync(claude(), "mine");
      else {
        mkdirSync(claude());
        writeFileSync(
          join(claude(), "SKILL.md"),
          "---\nname: plog\ndescription: another\nmetadata:\n  author: me\n---\nmine",
        );
      }
      for (const line of ["skill install --force", "skill uninstall --force"]) {
        const r = await plog(line);
        expect(r.code).toBe(2);
        expect(r.err).toMatch(/isn't plog's skill, so plog leaves it alone/);
      }
      const file = kind === "file" ? claude() : join(claude(), "SKILL.md");
      expect(readFileSync(file, "utf8")).toMatch(/mine$/);
      expect(existsSync(codex())).toBe(false);
    },
  );

  it("warns when Claude Code would use another version from the home folder", async () => {
    putVersion(claude(home), "0.0.1");
    const r = await plog("skill install");
    expect(r.json.warnings).toEqual([
      { code: "global_copy_wins", message: expect.stringMatching(/plog 0\.0\.1\) instead/) },
    ]);
    expect(r.json.next).toEqual(["plog skill install --global"]);
    expect((await plog("skill install --for codex")).json.warnings).toEqual([]);
    await plog("skill install --global");
    expect((await plog("skill install")).json.warnings).toEqual([]);
  });

  it("run in the home folder, the two places are one: no warning about itself", async () => {
    putVersion(claude(home), "0.0.1");
    const r = await plog("skill install", home);
    expect(r.actions).toEqual({ claude: "updated", codex: "installed" });
    expect(r.json.warnings).toEqual([]);
  });

  // Windows reports the same as for a missing folder, and fails on writing instead.
  it.skipIf(process.platform === "win32")(
    "a file in place of a folder: nothing is changed",
    async () => {
      writeFileSync(join(project, ".agents"), "a file in the way");
      for (const line of ["skill install", "skill uninstall"]) {
        const r = await plog(line);
        expect(r.code).toBe(1);
        expect(r.err).toMatch(/can't \w+( at)? \.agents.skills.plog \(E[A-Z]+\)/);
        expect(r.err).not.toMatch(/bug in plog/);
      }
      expect(readFileSync(join(project, ".agents"), "utf8")).toBe("a file in the way");
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "leaves the old skill whole when the new one can't be written",
    async () => {
      putVersion(codex(), "0.0.1");
      chmodSync(dirname(codex()), 0o555);
      const r = await plog("skill install");
      chmodSync(dirname(codex()), 0o755);
      expect(r.code).toBe(1);
      expect(versionIn(codex())).toBe("0.0.1");
      expect(r.err).toMatch(/can't change \.agents.skills.plog \(EACCES\)/);
      expect(r.err).toMatch(/Done before that: \.claude.skills.plog installed/);
    },
  );
});

describe("links", () => {
  const link = (to: string, at: string) => {
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(to, at, "junction");
  };

  it("--link needs --global", async () => {
    const r = await plog("skill install --link");
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--link needs --global/);
    expect(readdirSync(project)).toEqual([]);
  });

  it("--global --link links to the package's copy; uninstall removes only the link", async () => {
    putVersion(claude(home), "0.0.1");
    const r = await plog("skill install --global --link");
    expect(r.actions).toEqual({ claude: "linked", codex: "linked" });
    expect(lstatSync(claude(home)).isSymbolicLink()).toBe(true);
    expect(isCurrent(claude(home))).toBe(true);
    expect((await plog("skill install --global")).actions).toEqual(r.actions);

    expect((await plog("skill uninstall --global")).actions).toEqual({
      claude: "removed",
      codex: "removed",
    });
    expect(existsSync(claude(home))).toBe(false);
    expect(existsSync(join(bundledSkill().dir as string, "SKILL.md"))).toBe(true);
  });

  it("respects a link from Claude Code's folder to Codex's, the older layout", async () => {
    link(codex(), claude());
    const r = await plog("skill install");
    expect(r.actions).toEqual({ claude: "linked", codex: "installed" });
    expect(slashes(r.json.skills[0].to)).toBe(".agents/skills/plog");
    expect(lstatSync(claude()).isSymbolicLink()).toBe(true);
    expect(isCurrent(claude())).toBe(true);
    // Removing one agent's link leaves the other's skill.
    expect((await plog("skill uninstall --for claude")).actions).toEqual({ claude: "removed" });
    expect(isCurrent(codex())).toBe(true);
  });

  it("two agents' folders that are one folder: one copy, removed once", async () => {
    mkdirSync(join(project, ".agents", "skills"), { recursive: true });
    link(join(project, ".agents", "skills"), join(project, ".claude", "skills"));
    expect((await plog("skill install")).actions).toEqual({
      claude: "installed",
      codex: "linked",
    });
    expect(isCurrent(codex())).toBe(true);
    expect((await plog("skill uninstall")).code).toBe(0);
    expect(existsSync(codex())).toBe(false);
    expect(lstatSync(join(project, ".claude", "skills")).isSymbolicLink()).toBe(true);
  });

  it("doesn't write or delete through a link to somewhere else", async () => {
    const mine = join(root, "mine");
    mkdirSync(mine);
    writeFileSync(join(mine, "SKILL.md"), "my own skill");
    link(mine, claude());
    const r = await plog("skill install --for claude");
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/is a link to /);
    expect((await plog("skill uninstall --for claude")).code).toBe(2);
    // --force replaces the link, never what it points to.
    expect((await plog("skill install --for claude --force")).code).toBe(0);
    expect(lstatSync(claude()).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(mine, "SKILL.md"), "utf8")).toBe("my own skill");
  });
});

describe("plog skill uninstall", () => {
  it("takes out what install put in the current folder, and the folders it leaves empty", async () => {
    await plog("skill install");
    const r = await plog("skill uninstall");
    expect(r.code, r.err).toBe(0);
    expect(r.json.scope).toBe("project");
    expect(r.actions).toEqual({ claude: "removed", codex: "removed" });
    expect(readdirSync(project)).toEqual([]);
  });

  it("keeps everything else in .claude and .agents", async () => {
    await plog("skill install");
    writeFileSync(join(project, ".claude", "settings.json"), "{}");
    mkdirSync(join(project, ".agents", "skills", "other"));
    await plog("skill uninstall");
    expect(readdirSync(join(project, ".claude"))).toEqual(["settings.json"]);
    expect(readdirSync(join(project, ".agents", "skills"))).toEqual(["other"]);
  });

  it("--for removes one agent's, --global the home folder's", async () => {
    await plog("skill install");
    await plog("skill install --global");
    await plog("skill uninstall --for codex");
    expect([existsSync(claude()), existsSync(codex())]).toEqual([true, false]);
    await plog("skill uninstall --global");
    expect([existsSync(claude(home)), existsSync(codex(home))]).toEqual([false, false]);
    expect(existsSync(claude())).toBe(true);
    expect(existsSync(join(home, ".claude", "skills"))).toBe(true);
  });

  it("nothing here isn't an error, and it says where there is one", async () => {
    const none = await plog("skill uninstall");
    expect(none.code).toBe(0);
    expect(none.actions).toEqual({ claude: "absent", codex: "absent" });
    expect(none.json.next).toBeUndefined();

    await plog("skill install --global --for codex");
    const r = await plog("skill uninstall --for codex");
    expect(r.json.elsewhere.map(slashes)).toEqual(["~/.agents/skills/plog"]);
    expect(r.json.next).toEqual(["plog skill uninstall --for codex --global"]);
    expect(existsSync(codex(home))).toBe(true);
    expect((await plog("skill uninstall --for claude")).json.next).toBeUndefined();
  });

  it("removes a skill of any version, but an edited one only with --force", async () => {
    putVersion(claude(), "99.0.0");
    writeSkill(codex(), bundledSkill().files);
    edit(codex());
    const r = await plog("skill uninstall");
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/try: {2}plog skill uninstall --force/);
    expect(existsSync(claude())).toBe(true);
    expect((await plog("skill uninstall --force")).actions).toEqual({
      claude: "removed",
      codex: "removed",
    });
  });
});

describe("plog skill list", () => {
  const rows = async (cwd = project) => {
    const r = await plog("skill list", cwd);
    expect(r.code, r.err).toBe(0);
    return {
      next: r.json.next,
      out: r.out,
      rows: r.json.skills.map((s: Reported & { status: string; version: string | null }) => [
        slashes(s.dir),
        s.version,
        s.status,
      ]),
    };
  };

  it("shows the four places, and how to install when it is nowhere", async () => {
    const r = await rows();
    expect(r.rows).toEqual([
      [".claude/skills/plog", null, "absent"],
      [".agents/skills/plog", null, "absent"],
      ["~/.claude/skills/plog", null, "absent"],
      ["~/.agents/skills/plog", null, "absent"],
    ]);
    expect(r.next).toEqual(["plog skill install"]);
    // One line per place, to read like a table.
    expect(r.out.split("\n").filter((l) => l.includes('"agent"'))).toHaveLength(4);
  });

  it("tells current, older, newer, edited and foreign apart; next updates only what is older", async () => {
    await plog("skill install --for claude");
    putVersion(codex(), "0.0.1");
    putVersion(claude(home), "99.0.0");
    writeSkill(codex(home), bundledSkill().files);
    edit(codex(home));
    let r = await rows();
    expect(r.rows.map((x: string[]) => x[2])).toEqual(["current", "older", "newer", "edited"]);
    expect(r.rows[1][1]).toBe("0.0.1");
    expect(r.next).toEqual(["plog skill install --for codex"]);
    expect((await plog((r.next[0] as string).slice(5))).code).toBe(0);
    expect((await rows()).next).toBeUndefined();

    putVersion(claude(home), "0.0.1");
    putVersion(codex(home), "0.0.1");
    rmSync(claude(), { recursive: true });
    mkdirSync(claude());
    r = await rows();
    expect(r.rows[0]).toEqual([".claude/skills/plog", null, "not_plog"]);
    expect(r.next).toEqual(["plog skill install --global"]);
  });

  it("follows a link and says where it leads; changes nothing", async () => {
    await plog("skill install --global --link");
    const r = await plog("skill list");
    expect(r.json.skills[2]).toMatchObject({ status: "current", to: bundledSkill().dir });
    expect(readdirSync(project)).toEqual([]);
  });

  it("in the home folder, lists each place once", async () => {
    await plog("skill install --global");
    expect((await rows(home)).rows).toHaveLength(2);
  });
});

describe("where the skill is", () => {
  it("show prints SKILL.md, --path its folder", async () => {
    expect((await plog("skill show")).out).toBe(bundledSkill().files.get("SKILL.md"));
    expect((await plog("skill show --path")).out).toBe(`${bundledSkill().dir}\n`);
  });

  it("-v on any command warns about a skill of another version; without -v nothing", async () => {
    putVersion(claude(), "0.0.1");
    putVersion(codex(home), "99.0.0");
    const r = await plog("conn list -v");
    expect(r.err).toMatch(
      /warning: the skill in \.claude.skills.plog is from plog 0\.0\.1, .*plog skill install\n/,
    );
    expect(r.err).toMatch(/~.\.agents.skills.plog is from plog 99\.0\.0, .*Upgrade plog\./);
    expect((await plog("conn list")).err).not.toMatch(/skill/);
    await plog("skill install --force");
    await plog("skill install --global --force");
    expect((await plog("conn list -v")).err).not.toMatch(/skill/);
  });

  it("plog --help says where it is installed", async () => {
    expect((await plog("--help")).out).toMatch(/Agent skill: not installed here/);
    await plog("skill install --for codex");
    expect((await plog("--help")).out).toMatch(/Agent skill: in \.agents.skills.plog\.\n/);
  });
});
