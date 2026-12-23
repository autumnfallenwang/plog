/**
 * The files of a release (ADR 0030, ADR 0031). release.yml runs these in turn; so can you.
 *
 *   tsx scripts/release.ts check [tag]   the version, the tag and the changelog agree
 *   tsx scripts/release.ts notes         the release page: how to install, and this version's changelog
 *   tsx scripts/release.ts programs      release/programs/<system>/plog, with Bun
 *   tsx scripts/release.ts pack          release/files/: archives, npm package, skill, SHA256SUMS
 *
 * `programs` and `pack` come after `pnpm build`. Between them the pipeline signs the macOS programs.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { VERSION } from "../src/version";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "release");
const PROGRAMS = join(OUT, "programs");
const FILES = join(OUT, "files");

/** Our name → Bun's. Baseline: also for processors, and virtual ones, without AVX2. */
export const SYSTEMS = {
  "linux-x64": "bun-linux-x64-baseline",
  "linux-arm64": "bun-linux-arm64",
  "macos-arm64": "bun-darwin-arm64",
  "macos-x64": "bun-darwin-x64",
  "windows-x64": "bun-windows-x64-baseline",
} as const;
type System = keyof typeof SYSTEMS;
const ALL = Object.keys(SYSTEMS) as System[];

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const program = (system: System) => (system.startsWith("windows") ? "plog.exe" : "plog");

/** What it printed; what it said on stderr only when it fails (it's in the error). */
async function run(command: string, args: readonly string[], cwd = ROOT): Promise<string> {
  return (await promisify(execFile)(command, args, { cwd })).stdout;
}

/* ---------- check, notes ---------- */

/** A pre-release (0.1.0-rc.1) goes to npm's `next`; only a full release moves `latest`. */
export function npmTag(version: string): "latest" | "next" {
  return version.includes("-") ? "next" : "latest";
}

/** The changelog's part for a version; a pre-release shares its release's. */
export function changelogPart(changelog: string, version: string): { head: string; body: string } {
  const core = version.split("-")[0] as string;
  for (const part of changelog.split(/^## /m).slice(1)) {
    const [head = "", ...body] = part.split("\n");
    if (head.split(" ")[0] === core) return { head, body: body.join("\n").trim() };
  }
  throw new Error(`CHANGELOG.md has no section "## ${core}"`);
}

/** The text of the release page. Its commands get this very version, also when it's a test one. */
export function releaseNotes(version: string, changelog: string): string {
  const files = `https://github.com/autumnfallenwang/plog/releases/download/v${version}`;
  const test = npmTag(version) === "next";
  return [
    ...(test ? [`A test version of ${version.split("-")[0]}.`, ""] : []),
    "**Install** with Node 22.12 or later:",
    "",
    "```sh",
    `npm i -g @autumnfallenwang/plog@${version}`,
    "```",
    "",
    "Without Node, a single program. Linux and macOS, then Windows:",
    "",
    "```sh",
    `curl -fsSL ${files}/install.sh | sh`,
    "```",
    "",
    "```powershell",
    `irm ${files}/install.ps1 | iex`,
    "```",
    "",
    "If `plog` still starts another version or program, open a new terminal, or run `rehash` (zsh) or `hash -r` (bash).",
    "",
    "## What's in it",
    "",
    changelogPart(changelog, version).body,
  ].join("\n");
}

export function checkRelease(version: string, changelog: string, tag?: string): void {
  if (tag !== undefined && tag !== `v${version}`) {
    throw new Error(
      `the tag is ${tag}, but package.json says ${version}: it should be v${version}`,
    );
  }
  const semver = /^\d+\.\d+\.\d+(-(rc|beta)\.\d+)?$/;
  if (tag !== undefined && !semver.test(version)) {
    throw new Error(`${version} is no version to release: use 1.2.3 or 1.2.3-rc.1`);
  }
  const { head, body } = changelogPart(changelog, version);
  if (!body) throw new Error(`CHANGELOG.md says nothing about ${version}`);
  if (tag !== undefined && npmTag(version) === "latest" && !/\(\d{4}-\d\d-\d\d\)$/.test(head)) {
    throw new Error(`CHANGELOG.md needs the date of ${version}: "## ${version} (YYYY-MM-DD)"`);
  }
}

function check(tag: string | undefined): void {
  checkRelease(VERSION, read("CHANGELOG.md"), tag);
  const facts = { version: VERSION, npm_tag: npmTag(VERSION) };
  for (const [key, value] of Object.entries(facts)) {
    console.log(`${key}=${value}`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  }
}

/* ---------- programs ---------- */

async function programs(): Promise<void> {
  const bun = process.env.BUN ?? "bun";
  const wanted = read(".bun-version").trim();
  const found = (await run(bun, ["--version"])).trim();
  if (found !== wanted) {
    throw new Error(
      `this is Bun ${found}; releases are built with ${wanted} (.bun-version). Set BUN to its path.`,
    );
  }
  rmSync(PROGRAMS, { recursive: true, force: true });
  const build = async (system: System) => {
    const file = join(PROGRAMS, system, program(system));
    mkdirSync(join(PROGRAMS, system), { recursive: true });
    await run(bun, [
      "build",
      "--compile",
      // Nothing in the folder plog is started in may change how it runs.
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      `--target=${SYSTEMS[system]}`,
      "src/single.ts",
      "--outfile",
      file,
    ]);
    chmodSync(file, 0o755);
    console.log(`${system}: ${program(system)}`);
  };
  await Promise.all(ALL.map(build));
}

/* ---------- pack ---------- */

function notices(): string {
  const licence = (name: string) =>
    `## ${name} ${JSON.parse(read(`node_modules/${name}/package.json`)).version}\n\n${read(`node_modules/${name}/LICENSE`).trim()}\n`;
  const bun = read(".bun-version").trim();
  return [
    "# What else is in this program\n",
    "plog itself is under the licence in LICENSE. The program also contains:\n",
    licence("commander"),
    licence("yaml"),
    `## Bun ${bun}\n\nThe runtime. Its licence, and those of what it contains:\nhttps://github.com/oven-sh/bun/blob/bun-v${bun}/LICENSE.md\n`,
  ].join("\n");
}

/** No name, group or time of the machine that packs. */
const TAR = ["--sort=name", "--owner=0", "--group=0", "--numeric-owner"];

async function pack(): Promise<void> {
  rmSync(FILES, { recursive: true, force: true });
  mkdirSync(FILES, { recursive: true });
  const archive = async (system: System) => {
    const dir = join(PROGRAMS, system);
    copyFileSync(join(ROOT, "LICENSE"), join(dir, "LICENSE"));
    writeFileSync(join(dir, "THIRD-PARTY-NOTICES.md"), notices());
    chmodSync(join(dir, program(system)), 0o755); // artifacts lose it on their way
    const inside = [program(system), "LICENSE", "THIRD-PARTY-NOTICES.md"];
    const name = join(FILES, `plog-${VERSION}-${system}`);
    if (system.startsWith("windows")) await run("zip", ["-qX9", `${name}.zip`, ...inside], dir);
    else await run("tar", [...TAR, "-czf", `${name}.tar.gz`, ...inside], dir);
  };
  await Promise.all(ALL.map(archive));

  const packed = mkdtempSync(join(OUT, "npm-"));
  await run("pnpm", ["pack", "--pack-destination", packed]);
  const [tgz] = readdirSync(packed);
  renameSync(join(packed, tgz as string), join(FILES, `plog-${VERSION}.tgz`)); // ADR 0017
  rmSync(packed, { recursive: true });

  await run(
    "zip",
    ["-qrX9", join(FILES, `plog-skill-${VERSION}.zip`), "plog"],
    join(ROOT, "skills"),
  );

  for (const name of ["install.sh", "install.ps1"]) {
    const text = read(`scripts/install/${name}`);
    if (!text.includes("@VERSION@")) throw new Error(`${name} has no place for the version`);
    writeFileSync(join(FILES, name), text.replaceAll("@VERSION@", VERSION));
  }

  const sums = readdirSync(FILES)
    .sort()
    .map(
      (f) =>
        `${createHash("sha256")
          .update(readFileSync(join(FILES, f)))
          .digest("hex")}  ${f}\n`,
    );
  writeFileSync(join(FILES, "SHA256SUMS"), sums.join(""));
  console.log(sums.join("").trimEnd());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, tag] = process.argv.slice(2);
  try {
    if (command === "check") check(tag);
    else if (command === "notes") console.log(releaseNotes(VERSION, read("CHANGELOG.md")));
    else if (command === "programs") await programs();
    else if (command === "pack") await pack();
    else throw new Error("usage: release.ts check [tag] | notes | programs | pack");
  } catch (e) {
    console.error(`release: ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
