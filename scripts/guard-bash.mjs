#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook for Bash (.claude/settings.json): the dev flow in CLAUDE.md,
 * enforced for Claude.
 *   - `git commit` on main or master: refused (step 1: work on a feature branch).
 *   - `git push`, `gh pr merge`, and `git merge` while on main: the sensitive check
 *     (scripts/check-outgoing.ts) runs first, and a problem refuses the command (step 5).
 *   - `git commit`, `git push`, `git merge`, `gh pr create`, `gh pr merge`: otherwise always asks
 *     the user, whatever the permission mode (step 4: nothing goes out without the user's OK).
 * Anything else passes untouched. Reads the hook's JSON on stdin, answers in JSON on stdout.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The plog checkout this guard belongs to: the checker and tsx live there. */
const PLOG = join(dirname(fileURLToPath(import.meta.url)), "..");

const input = JSON.parse(readFileSync(0, "utf8") || "{}");
const command = String(input.tool_input?.command ?? "");
const cwd = input.cwd || process.cwd();

/** Each simple command of a compound line (cd x && git commit …; a | b; a; b). */
const parts = command
  .split(/&&|\|\||;|\||\n/)
  .map((p) => p.trim().replace(/^(?:[A-Z_][A-Z0-9_]*=\S*\s+)+/, ""));

const git = (sub) =>
  parts.some((p) => new RegExp(`^git(?:\\s+-C\\s+\\S+)?(?:\\s+-c\\s+\\S+)*\\s+${sub}\\b`).test(p));
const gh = (sub) => parts.some((p) => new RegExp(`^gh\\s+pr\\s+${sub}\\b`).test(p));

function branch() {
  try {
    return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
}

function answer(decision, reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision,
        permissionDecisionReason: reason,
      },
    }),
  );
  process.exit(0);
}

function sensitiveCheck(args = []) {
  let root = cwd;
  try {
    root = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" }).trim();
  } catch {
    // not in a checkout: run from cwd and let the checker say so
  }
  // Through node itself: Windows can't start pnpm's wrapper in .bin.
  const r = spawnSync(
    process.execPath,
    [join(PLOG, "node_modules/tsx/dist/cli.mjs"), join(PLOG, "scripts/check-outgoing.ts"), ...args],
    { cwd: root, encoding: "utf8" },
  );
  if (r.error)
    return {
      ok: false,
      report: `couldn't run the sensitive check: ${r.error.message} (run pnpm install)`,
    };
  return { ok: r.status === 0, report: `${r.stderr}${r.stdout}`.trim() };
}

const committing = git("commit");
const pushing = git("push");
const merging = git("merge");
const prCreate = gh("create");
const prMerge = gh("merge");
if (!(committing || pushing || merging || prCreate || prMerge)) process.exit(0);

const on = branch();
if (committing && (on === "main" || on === "master")) {
  answer(
    "deny",
    `plog's dev flow: no commits on ${on}. Create a feature branch first (git switch -c feat/<name>), see CLAUDE.md step 1.`,
  );
}
if (pushing || prMerge || (merging && (on === "main" || on === "master"))) {
  // What `git merge` would bring in: its last argument that is neither an option nor a
  // redirection (`2>&1`, `>file`), if git knows it.
  const words = (parts.find((p) => /^git\b.*\bmerge\b/.test(p)) ?? "")
    .split(/\s+/)
    .filter((w) => w && !w.startsWith("-") && !/^\d*[<>]/.test(w));
  const ref = merging ? words.slice(words.indexOf("merge") + 1).pop() : undefined;
  let target;
  if (ref) {
    try {
      execFileSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
        cwd,
        stdio: "ignore",
      });
      target = ref;
    } catch {
      target = undefined;
    }
  }
  const check = sensitiveCheck(merging && target ? [`HEAD..${target}`] : []);
  if (!check.ok) {
    answer(
      "deny",
      `plog's dev flow, step 5: the sensitive check failed, so nothing goes out.\n${check.report}`,
    );
  }
  answer(
    "ask",
    `plog's dev flow, step 4: needs the user's OK. The sensitive check passed.\n${check.report}`,
  );
}
answer("ask", "plog's dev flow, step 4: commits and pull requests need the user's OK.");
