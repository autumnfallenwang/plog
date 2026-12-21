/**
 * Fails if files (or a packed .tgz) contain a tenant host, an email, a JWT, a private key or a
 * secret value (development.md "Tests" 4). Placeholders such as <tenant> and <secret> are fine.
 *
 *   tsx scripts/check-no-secrets.ts [--tgz <file.tgz>]... <path>...
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { findSensitive } from "../src/core/sensitive";

const SKIP_DIRS = new Set(["node_modules", ".git", "coverage", "plog-out", "private"]);
const BINARY = /\.(png|jpe?g|gif|ico|zip|gz|tgz|exe|woff2?)$/i;

export interface Report {
  files: number;
  problems: string[];
}

function scan(name: string, text: string, report: Report): void {
  report.files++;
  for (const f of findSensitive(text))
    report.problems.push(`${name}:${f.line}: ${f.kind} (${f.excerpt})`);
}

function scanPath(path: string, report: Report): void {
  const stat = statSync(path);
  if (stat.isDirectory()) {
    for (const entry of readdirSync(path)) {
      if (!SKIP_DIRS.has(entry)) scanPath(join(path, entry), report);
    }
  } else if (!BINARY.test(path)) {
    scan(path, readFileSync(path, "utf8"), report);
  }
}

/** Reads the files of a .tgz (ustar) without a tar binary, so this runs the same on every OS. */
export function tgzEntries(data: Buffer): Array<{ name: string; text: string }> {
  const tar = gunzipSync(data);
  const entries: Array<{ name: string; text: string }> = [];
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const field = (start: number, length: number) =>
      header
        .subarray(start, start + length)
        .toString("utf8")
        .replace(/\0.*$/s, "");
    const prefix = field(345, 155);
    const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    const type = field(156, 1);
    const body = tar.subarray(at + 512, at + 512 + size);
    if ((type === "0" || type === "") && !BINARY.test(name)) {
      entries.push({ name, text: body.toString("utf8") });
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

export function check(paths: readonly string[], tgzs: readonly string[]): Report {
  const report: Report = { files: 0, problems: [] };
  for (const p of paths) scanPath(p, report);
  for (const t of tgzs) {
    for (const e of tgzEntries(readFileSync(t))) scan(`${t}!${e.name}`, e.text, report);
  }
  return report;
}

function cli(argv: readonly string[]): number {
  const paths: string[] = [];
  const tgzs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--tgz") tgzs.push(argv[++i] ?? "");
    else paths.push(a);
  }
  if (paths.length === 0 && tgzs.length === 0) {
    process.stderr.write("usage: check-no-secrets.ts [--tgz <file.tgz>]... <path>...\n");
    return 2;
  }
  const report = check(paths, tgzs);
  if (report.problems.length > 0) {
    process.stderr.write(`${report.problems.join("\n")}\n`);
    process.stderr.write(
      `no-secrets: ${report.problems.length} problem(s) in ${report.files} files\n`,
    );
    return 1;
  }
  process.stdout.write(`no-secrets: ${report.files} files clean\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = cli(process.argv.slice(2));
}
