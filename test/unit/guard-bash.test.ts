import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The Claude Code hook (scripts/guard-bash.mjs), run as Claude Code runs it: the tool call's JSON
 * on stdin, a decision in JSON on stdout. The git repository is a throwaway one with a main branch
 * and two feature branches, one clean and one adding an email address.
 */
const GUARD = join(import.meta.dirname, "..", "..", "scripts", "guard-bash.mjs");
let repo = "";

function git(...args: string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Guard Test",
      "-c",
      "user.email=guard@example.org",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

function commit(file: string, text: string, message: string): void {
  writeFileSync(join(repo, file), text);
  git("add", file);
  git("commit", "-qm", message);
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "plog-guard-"));
  git("init", "-q", "-b", "main");
  commit("README.md", "hello\n", "Start");
  git("switch", "-q", "-c", "feat/clean");
  commit("notes.md", "plain notes\n", "Add notes");
  git("switch", "-q", "-c", "feat/leaky", "main");
  commit("contact.md", `ask ${["someone", "realcompany.com"].join("@")}\n`, "Add contact");
  git("switch", "-q", "main");
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

function guard(command: string): { decision: string; reason: string } | undefined {
  const r = spawnSync(process.execPath, [GUARD], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: repo }),
    encoding: "utf8",
  });
  if (r.stdout === "") return undefined;
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}

describe("guard-bash (the dev flow, enforced for Claude)", () => {
  it("lets every other command through untouched", () => {
    expect(guard("git status")).toBeUndefined();
    expect(guard("git log --oneline | head")).toBeUndefined();
    expect(guard("echo git commit is mentioned here")).toBeUndefined();
  });

  it("refuses a commit on main, alone or inside a compound command", () => {
    for (const cmd of ["git commit -m x", "cd . && git commit -am x", "FOO=1 git commit -m x"]) {
      expect(guard(cmd)?.decision, cmd).toBe("deny");
    }
    expect(guard("git commit -m x")?.reason).toMatch(/no commits on main/);
  });

  it("asks before a commit on a branch", () => {
    git("switch", "-q", "feat/clean");
    try {
      expect(guard("git commit -m x")?.decision).toBe("ask");
      expect(guard("gh pr create --fill")?.decision).toBe("ask");
    } finally {
      git("switch", "-q", "main");
    }
  });

  it("checks what a merge into main brings in, ignoring options and redirections", () => {
    const clean = guard("git merge --no-ff feat/clean 2>&1");
    expect(clean?.decision).toBe("ask");
    expect(clean?.reason).toMatch(/1 commit \(HEAD\.\.feat\/clean\)[\s\S]*clean/);
    const leaky = guard("git merge --no-commit feat/leaky 2>&1 | tail -3");
    expect(leaky?.decision).toBe("deny");
    expect(leaky?.reason).toMatch(/contact\.md:1: email/);
    expect(leaky?.reason).not.toContain("realcompany");
  });

  it("refuses when the check itself can't run, rather than letting the command through", () => {
    // pnpm's .bin/tsx is a shell wrapper: run it directly, as the guard does.
    const r = spawnSync(
      join(import.meta.dirname, "..", "..", "node_modules", ".bin", "tsx"),
      [join(import.meta.dirname, "..", "..", "scripts", "check-outgoing.ts"), "no-such..branch"],
      {
        cwd: repo,
        encoding: "utf8",
      },
    );
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/git doesn't know the range no-such\.\.branch/);
  });
});
