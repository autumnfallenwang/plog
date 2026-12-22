import { closeSync, mkdirSync, openSync, writeFileSync, writeSync } from "node:fs";
import { dirname, isAbsolute, relative } from "node:path";
import { shellWord } from "../cli/parse";
import { ExitCode, PlogError, UsageError } from "../core/exit";
import { TEXT_SOURCES } from "../core/filters";
import { expandPath } from "../core/home";
import type { Io } from "../core/io";
import type { LogEvent } from "../core/logapi";

/** What search and tail share: sources, output files, fragments of split entries. */

/** -c a,b,c → [a, b, c]: trimmed, de-duplicated, none empty. pctl defaulted to idm-config. */
export function parseSources(text: unknown, command: string, conn: string): string[] {
  if (typeof text !== "string" || text.trim() === "") {
    throw new UsageError({
      message: `${command} needs -c: which log sources to read.`,
      why: "plog has no default source, so it can't read the wrong one without saying so.",
      tries: [
        `${command} ${conn} -c am-core${command.endsWith("search") ? " --since 30m" : ""}`,
        "plog help sources",
      ],
    });
  }
  const sources = [...new Set(text.split(",").map((s) => s.trim()))];
  if (sources.some((s) => s === "")) {
    throw new UsageError({
      message: `-c ${text} has an empty source name.`,
      tries: [`${command} ${conn} -c ${sources.filter(Boolean).join(",")}`],
    });
  }
  return sources;
}

/** 20261221T180000Z, for default file names. */
export function compact(d: Date): string {
  return d
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replace(/[-:]/g, "");
}

/** A path as the user wrote it (relative to the working folder) made absolute. */
export function resolvePath(io: Io, path: string): string {
  return expandPath(path, io);
}

/** For the summary: relative to the working folder when inside it. */
export function shown(io: Io, path: string): string {
  const rel = relative(io.cwd, path);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path;
}

/**
 * The tenant stores a JSON event too large for one entry as two text/plain entries. Every source
 * but idm-core is JSON (live), so a text event from one of them is a fragment of a split entry.
 */
export function isFragment(e: LogEvent): boolean {
  return e.type === "text/plain" && typeof e.source === "string" && !TEXT_SOURCES.has(e.source);
}

/** An events file opened for writing, written a batch at a time (a killed run keeps it). */
export class EventFile {
  private fd: number;
  constructor(
    readonly path: string,
    private readonly io: Io,
  ) {
    try {
      mkdirSync(dirname(path), { recursive: true });
      this.fd = openSync(path, "w");
    } catch (e) {
      throw cantWrite(path, e);
    }
  }
  write(lines: readonly string[]): void {
    if (lines.length === 0) return;
    try {
      writeSync(this.fd, `${lines.join("\n")}\n`);
    } catch (e) {
      throw cantWrite(this.path, e);
    }
  }
  close(): void {
    try {
      closeSync(this.fd);
    } catch {
      // already closed
    }
  }
  get shown(): string {
    return shown(this.io, this.path);
  }
}

function cantWrite(path: string, e: unknown): PlogError {
  const code = (e as NodeJS.ErrnoException)?.code ?? String(e);
  return new PlogError(ExitCode.Failure, {
    message: `can't write ${path} (${code}).`,
    why: "The events go to a file; check the folder exists or can be created, and the disk isn't full.",
  });
}

/** A result file of an analysis command (stats.json, patterns.json), with its folder. */
export function writeJsonFile(path: string, value: unknown): void {
  writeTextFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function writeTextFile(path: string, text: string): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  } catch (e) {
    throw cantWrite(path, e);
  }
}

/** argv-style word for a suggested command. */
export const word = shellWord;
