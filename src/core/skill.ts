import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse } from "yaml";
import { VERSION } from "../version";
import { ExitCode, PlogError } from "./exit";
import type { Io } from "./io";
import { isPlainObject } from "./json";

/**
 * The agent skill that ships with plog (ADR 0013), and its copies in the folders where Claude Code
 * and Codex look (ADR 0026). SKILL.md's front matter carries plog's version and a digest of the
 * skill's files, so a copy says by itself where it comes from and whether someone edited it.
 */

export const SKILL_NAME = "plog";

/** A skill's files: path inside the folder (with /) → text. */
export type SkillFiles = ReadonlyMap<string, string>;

export interface Bundle {
  /** Missing in a single program, which carries the files inside (ADR 0031). */
  dir?: string;
  files: SkillFiles;
  version: string;
  digest: string;
}

export const AGENTS = {
  claude: { label: "Claude Code", folder: ".claude" },
  codex: { label: "Codex", folder: ".agents" },
} as const;
export type Agent = keyof typeof AGENTS;
export const ALL_AGENTS = Object.keys(AGENTS) as Agent[];
export type Scope = "project" | "global";

/** Where an agent looks for the skill: in the current folder, or in the home folder. */
export function skillDir(io: Pick<Io, "cwd" | "homedir">, agent: Agent, scope: Scope): string {
  const root = scope === "global" ? io.homedir : io.cwd;
  return join(root, AGENTS[agent].folder, "skills", SKILL_NAME);
}

/** For messages: relative to the working folder, or with ~ for the home folder. */
export function shownDir(io: Pick<Io, "cwd" | "homedir">, path: string): string {
  for (const [root, prefix] of [
    [io.cwd, ""],
    [io.homedir, `~${sep}`],
  ] as const) {
    const rel = relative(root, path);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return prefix + rel;
  }
  return path;
}

/* ---------- what a skill folder holds ---------- */

const DIGEST_LINE = /^( *plog-digest:).*$/m;

/** Over every file, line endings aside (git may change those), without the digest's own line. */
export function digestOf(files: SkillFiles): string {
  const hash = createHash("sha256");
  for (const path of [...files.keys()].sort()) {
    const text = (files.get(path) as string).replace(/\r\n/g, "\n");
    const body = path === "SKILL.md" ? text.replace(DIGEST_LINE, "$1") : text;
    hash.update(`${path}\n${body.length}\n${body}\n`);
  }
  return hash.digest("hex").slice(0, 16);
}

export interface FrontMatter {
  name: string;
  description: string;
  version: string;
  digest: string;
}

/** plog's front matter, or undefined when the text isn't plog's SKILL.md. */
export function frontMatter(text: string): FrontMatter | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m) return undefined;
  let head: unknown;
  try {
    head = parse(m[1] as string);
  } catch {
    return undefined;
  }
  if (!isPlainObject(head) || !isPlainObject(head.metadata)) return undefined;
  const { name, description } = head;
  const version = head.metadata["plog-version"];
  const digest = head.metadata["plog-digest"];
  if (name !== SKILL_NAME || typeof version !== "string") return undefined;
  return { name, description: String(description ?? ""), version, digest: String(digest ?? "") };
}

/** Written by the system beside files, never by a person. */
const JUNK = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

export function readFiles(dir: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (at: string, prefix: string) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (JUNK.has(e.name)) continue;
      const path = `${prefix}${e.name}`;
      if (e.isDirectory()) walk(join(at, e.name), `${path}/`);
      else files.set(path, e.isFile() ? readFileSync(join(at, e.name), "utf8") : "(not a file)");
    }
  };
  walk(dir, "");
  return files;
}

let bundle: Bundle | undefined;

/** For the single programs: the skill's files, from inside the program itself. */
export function carrySkill(files: Readonly<Record<string, string>>): void {
  const front = frontMatter(files["SKILL.md"] ?? "");
  if (!front) throw new Error("the program was built without its skill");
  bundle = { files: new Map(Object.entries(files)), version: front.version, digest: front.digest };
}

/** The copy that ships with this plog: `skills/plog` beside `dist` (or `src`). */
export function bundledSkill(): Bundle {
  if (bundle) return bundle;
  for (let at = import.meta.dirname; ; at = dirname(at)) {
    const dir = join(at, "skills", SKILL_NAME);
    const front = existsSync(join(dir, "SKILL.md"))
      ? frontMatter(readFileSync(join(dir, "SKILL.md"), "utf8"))
      : undefined;
    if (front) {
      bundle = { dir, files: readFiles(dir), version: front.version, digest: front.digest };
      return bundle;
    }
    if (dirname(at) === at) break;
  }
  throw new PlogError(ExitCode.Failure, {
    message: "this plog came without its skill.",
    why: "The folder skills/plog should be beside plog's own files; install plog again.",
  });
}

/* ---------- what is in a place already ---------- */

export type Found =
  | { kind: "absent" }
  /** A link, wherever it points; `to` is absolute, and may not exist. */
  | { kind: "link"; to: string; ours: boolean }
  | { kind: "skill"; version: string; digest: string; edited: boolean }
  /** A file, or a folder that isn't plog's skill. */
  | { kind: "other" };

export function inspect(dir: string): Found {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return { kind: "absent" };
  if (stat.isSymbolicLink()) {
    const to = resolve(dirname(dir), readlinkSync(dir));
    const target = existsSync(to) ? inspectFolder(real(to)) : undefined;
    // A dead link holds nothing; one named after the skill was made for it.
    const ours = target ? target.kind === "skill" : basename(to) === SKILL_NAME;
    return { kind: "link", to, ours };
  }
  return stat.isDirectory() ? inspectFolder(dir) : { kind: "other" };
}

function inspectFolder(dir: string): Found {
  const file = join(dir, "SKILL.md");
  if (!existsSync(file)) return { kind: "other" };
  const front = frontMatter(readFileSync(file, "utf8"));
  if (!front) return { kind: "other" };
  const digest = digestOf(readFiles(dir));
  return { kind: "skill", version: front.version, digest, edited: digest !== front.digest };
}

/** The path with links resolved as far as it exists, to compare two places. */
export function real(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(real(parent), basename(path));
}

/** The place itself, its parents' links resolved but not its own. */
export function realPlace(dir: string): string {
  return join(real(dirname(dir)), basename(dir));
}

/** Negative when a is older than b. A pre-release (0.2.0-dev) comes before its release. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core = "", ...pre] = v.split("+")[0]?.split("-") ?? [];
    return { nums: core.split(".").map((n) => Number(n) || 0), pre: pre.join("-") };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre.localeCompare(y.pre, "en", { numeric: true });
}

/* ---------- writing and removing ---------- */

/** Removes what is in the place: a link itself, never what it points to. */
export function clear(dir: string): void {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink()) rmSync(dir);
  else rmSync(dir, { recursive: true });
}

/** Writes the files beside the place first, then swaps them in: a stopped run leaves no half skill. */
export function writeSkill(dir: string, files: SkillFiles): void {
  const parent = dirname(dir);
  mkdirSync(parent, { recursive: true });
  const fresh = mkdtempSync(join(parent, ".plog-new-"));
  try {
    // A folder inside it: mkdtemp's own is owner-only, the skill's gets the usual permissions.
    const folder = join(fresh, SKILL_NAME);
    for (const [path, text] of files) {
      const file = join(folder, ...path.split("/"));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    clear(dir);
    renameSync(folder, dir);
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}

export function linkSkill(dir: string, to: string): void {
  mkdirSync(dirname(dir), { recursive: true });
  clear(dir);
  // On Windows a junction needs no special permission.
  symlinkSync(to, dir, "junction");
}

/** After a removal in a project: `.claude/skills` and `.claude` go too when nothing is left in them. */
export function removeEmptyParents(dir: string): void {
  for (const parent of [dirname(dir), dirname(dirname(dir))]) {
    try {
      if (lstatSync(parent).isSymbolicLink()) return;
      rmdirSync(parent); // refuses a folder that isn't empty
    } catch {
      return;
    }
  }
}

/* ---------- for every other command ---------- */

export interface Installed {
  agent: Agent;
  scope: Scope;
  dir: string;
  version: string;
  digest: string;
}

/** plog's skill in the four places an agent would find it from here. */
export function installedSkills(io: Pick<Io, "cwd" | "homedir">): Installed[] {
  const found: Installed[] = [];
  const seen = new Set<string>();
  for (const scope of ["project", "global"] as const) {
    for (const agent of ALL_AGENTS) {
      const dir = skillDir(io, agent, scope);
      try {
        if (seen.has(realPlace(dir))) continue;
        seen.add(realPlace(dir));
        const at = existsSync(dir) ? inspectFolder(real(dir)) : undefined;
        if (at?.kind === "skill") {
          found.push({ agent, scope, dir, version: at.version, digest: at.digest });
        }
      } catch {
        // A folder that can't be read: only the skill commands themselves report that.
      }
    }
  }
  return found;
}

/** For -v: installed skills of another version than this plog. */
export function staleSkillWarnings(io: Pick<Io, "cwd" | "homedir">): string[] {
  return installedSkills(io)
    .filter((s) => s.version !== VERSION)
    .map((s) => {
      const older = compareVersions(s.version, VERSION) < 0;
      const flags = s.scope === "global" ? " --global" : "";
      return `the skill in ${shownDir(io, s.dir)} is from plog ${s.version}, this is ${VERSION}. ${
        older ? `Update it: plog skill install${flags}` : "Upgrade plog."
      }`;
    });
}
