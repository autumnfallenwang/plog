/**
 * The check before a push or merge (CLAUDE.md, step 5): nothing about a real environment leaves
 * this machine. It reads what is about to go out (every commit's message, the paths it adds and
 * the lines it adds, and the branch name) and looks for three things:
 *
 *  1. the generic patterns of the no-secrets check (src/core/sensitive.ts): tenant hosts, emails,
 *     JWTs, private keys, secret values;
 *  2. the words in private/sensitive-words.txt (git-ignored, one per line, case ignored): tenant
 *     and customer names that no pattern can know and that the public repo mustn't list;
 *  3. the values in this machine's profiles, read at check time and never written or printed:
 *     pctl's ~/.pctl/connections.json and plog's connections.json (PLOG_HOME or ~/.plog): hosts
 *     and their tenant part, key ids, account ids, secrets, private-key parts.
 *
 * It prints where (commit, file, line) and what kind of thing, never the value, and exits 1 if
 * anything is found.
 *
 *   tsx scripts/check-outgoing.ts                  the current branch's commits not yet on origin
 *   tsx scripts/check-outgoing.ts <rev-range>      any range, e.g. origin/main..feat/x
 *   tsx scripts/check-outgoing.ts --pre-push       as git's pre-push hook (refs on stdin)
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { findSensitive } from "../src/core/sensitive";

export interface Rule {
  /** What it is, for the report: "private word", "a value from ~/.pctl: log API secret". */
  kind: string;
  /** Lower case; matched case-insensitively. */
  needle: string;
}

export interface Problem {
  where: string;
  kind: string;
}

/** private/sensitive-words.txt: one word or name per line; # starts a comment. */
export function loadWords(file: string): Rule[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .map((l) => l.replace(/#.*/, "").trim())
    .filter((w) => w.length >= 3)
    .map((w) => ({ kind: "a word from private/sensitive-words.txt", needle: w.toLowerCase() }));
}

function hostRules(url: unknown, from: string): Rule[] {
  if (typeof url !== "string") return [];
  try {
    const host = new URL(url).host.toLowerCase();
    const tenant = host.split(".")[0]?.replace(/^openam-/, "") ?? "";
    return [
      { kind: `a host from ${from}`, needle: host },
      ...(tenant.length >= 6 ? [{ kind: `a tenant name from ${from}`, needle: tenant }] : []),
    ];
  } catch {
    return [];
  }
}

function valueRules(values: Record<string, unknown>, from: string): Rule[] {
  return Object.entries(values)
    .filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length >= 6)
    .map(([what, v]) => ({ kind: `a value from ${from}: ${what}`, needle: v.toLowerCase() }));
}

function jwkParts(jwk: unknown): Record<string, unknown> {
  let k = jwk;
  if (typeof k === "string") {
    try {
      k = JSON.parse(k);
    } catch {
      return {};
    }
  }
  if (!k || typeof k !== "object") return {};
  const o = k as Record<string, unknown>;
  return { "private key d": o.d, "private key p": o.p, "private key q": o.q, "key modulus": o.n };
}

/** Every real value in pctl's and plog's profiles on this machine. */
export function profileRules(env: NodeJS.ProcessEnv, home: string): Rule[] {
  const rules: Rule[] = [];
  const read = (file: string): unknown => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return undefined;
    }
  };
  const pctl = read(join(home, ".pctl", "connections.json")) as
    | Record<string, Record<string, unknown>>
    | undefined;
  for (const p of Object.values(pctl ?? {})) {
    if (!p || typeof p !== "object") continue;
    rules.push(
      ...hostRules(p.platform_url, "~/.pctl"),
      ...valueRules(
        {
          "service account id": p.service_account_id,
          "log API key id": p.log_api_key,
          "log API secret": p.log_api_secret,
          "admin user": p.admin_username,
          "admin password": p.admin_password,
          ...jwkParts(p.service_account_jwk),
        },
        "~/.pctl",
      ),
    );
    // Hosts named in a profile's description (often the tenant's own sign-in domain).
    for (const m of String(p.description ?? "").matchAll(/\b[a-z0-9-]+(?:\.[a-z0-9-]+){2,}\b/gi)) {
      rules.push({ kind: "a host from a ~/.pctl description", needle: m[0].toLowerCase() });
    }
  }
  const plogHome = env.PLOG_HOME ?? join(home, ".plog");
  const plog = read(join(plogHome, "connections.json")) as
    | { profiles?: Record<string, Record<string, unknown>> }
    | undefined;
  for (const p of Object.values(plog?.profiles ?? {})) {
    rules.push(
      ...hostRules(p.platform, "plog's profiles"),
      ...valueRules(
        {
          "service account id": p.sa_id,
          "log API key id": p.log_api_key,
          "log API secret": p.log_api_secret,
          ...jwkParts(p.sa_jwk),
        },
        "plog's profiles",
      ),
    );
  }
  return rules;
}

/**
 * Scans `git log -p` output: commit messages, added paths and added lines. The generic patterns
 * skip the commit header lines (author emails are the committer's own identity).
 */
export function scanLog(log: string, rules: readonly Rule[]): Problem[] {
  const problems: Problem[] = [];
  let commit = "";
  let file = "";
  let line = 0;
  let inMessage = false;
  const check = (text: string, where: string, generic: boolean) => {
    const lower = text.toLowerCase();
    for (const r of rules) {
      if (lower.includes(r.needle)) problems.push({ where, kind: r.kind });
    }
    if (generic) for (const f of findSensitive(text)) problems.push({ where, kind: f.kind });
  };
  for (const raw of log.split("\n")) {
    const c = raw.match(/^commit ([0-9a-f]{7,40})/);
    if (c) {
      commit = (c[1] as string).slice(0, 7);
      file = "";
      inMessage = false;
      continue;
    }
    if (/^(Author|AuthorDate|Commit|CommitDate|Date|Merge):/.test(raw)) {
      inMessage = true;
      continue;
    }
    if (raw.startsWith("diff --git ")) {
      inMessage = false;
      continue;
    }
    const added = raw.match(/^\+\+\+ b\/(.*)$/);
    if (added) {
      file = added[1] as string;
      check(file, `${commit} ${file} (the path)`, true);
      continue;
    }
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (file && raw.startsWith("+")) {
      check(raw.slice(1), `${commit} ${file}:${line}`, true);
      line++;
      continue;
    }
    if (file && !raw.startsWith("-")) {
      line++;
      continue;
    }
    if (inMessage && raw.startsWith("    ")) check(raw, `${commit} (commit message)`, true);
  }
  return problems;
}

function git(args: readonly string[], input?: string): string {
  return execFileSync("git", args, {
    encoding: "utf8",
    input,
    maxBuffer: 1 << 30,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

const ZERO = /^0+$/;

/** The `git log` arguments for what's going out. */
function ranges(argv: readonly string[], stdin: string): string[][] {
  if (argv[0] === "--pre-push") {
    return stdin
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(" "))
      .filter(([, local]) => local && !ZERO.test(local))
      .map(([, local, , remote]) =>
        remote && !ZERO.test(remote)
          ? [`${remote}..${local}`]
          : [local as string, "--not", "--remotes"],
      );
  }
  if (argv.length > 0) return [argv as string[]];
  let upstream = "";
  try {
    upstream = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).trim();
  } catch {
    upstream = "";
  }
  return [upstream ? [`${upstream}..HEAD`] : ["HEAD", "--not", "--remotes"]];
}

export function run(argv: readonly string[], stdin = ""): number {
  const rules = [
    ...loadWords(join("private", "sensitive-words.txt")),
    ...profileRules(process.env, homedir()),
  ];
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const problems = scanLog(`commit 0000000\nAuthor: -\n\n    ${branch}\n`, rules).map((p) => ({
    ...p,
    where: "the branch name",
  }));
  let commits = 0;
  for (const r of ranges(argv, stdin)) {
    try {
      commits += Number(git(["rev-list", "--count", ...r]).trim());
    } catch {
      console.error(
        `check-outgoing: git doesn't know the range ${r.join(" ")}, so nothing was checked.`,
      );
      return 2;
    }
    problems.push(
      ...scanLog(git(["log", "-p", "--no-color", "--no-ext-diff", "--format=fuller", ...r]), rules),
    );
  }
  const words = rules.filter((r) => r.kind.startsWith("a word")).length;
  console.error(
    `check-outgoing: ${commits} commit${commits === 1 ? "" : "s"} (${argv[0] && argv[0] !== "--pre-push" ? argv.join(" ") : `going out from ${branch}`}); ${words} private word${words === 1 ? "" : "s"}, ${rules.length - words} profile values, and the generic patterns`,
  );
  if (problems.length === 0) {
    console.error("check-outgoing: clean");
    return 0;
  }
  for (const p of problems) console.error(`  ${p.where}: ${p.kind}`);
  console.error(
    `check-outgoing: ${problems.length} problem${problems.length === 1 ? "" : "s"}; nothing should go out until they're gone (fix the commit: git commit --amend, or git rebase -i).`,
  );
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const argv = process.argv.slice(2);
  const stdin = argv[0] === "--pre-push" ? readFileSync(0, "utf8") : "";
  process.exitCode = run(argv, stdin);
}
