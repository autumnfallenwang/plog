import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { UsageError } from "./exit";
import { isPlainObject, parseJsonQuietly } from "./json";
import type { LogEvent } from "./logapi";

/**
 * Events from files plog wrote (search's events.jsonl, tail's or feed's .jsonl), one line at a
 * time, so a file larger than memory works. A folder means its .jsonl files, oldest name first.
 */

const CHUNK = 1 << 20;

/**
 * The files --in names. In a folder, some hold what isn't part of the run's own events: what
 * --split-noise set aside, and what was read only to compare with. Those are left out.
 */
const ASIDE = /(^|\.)noise\.jsonl$|^baseline\.jsonl$|-before\.jsonl$/;

export function savedFiles(
  path: string,
  shown: string,
  example: string,
  option = "--in",
): string[] {
  let files: string[];
  try {
    files = statSync(path).isDirectory()
      ? readdirSync(path)
          .filter((f) => f.endsWith(".jsonl") && !ASIDE.test(f))
          .sort()
          .map((f) => join(path, f))
      : [path];
  } catch {
    throw new UsageError({
      message: `${option} ${shown}: there is no such file or folder.`,
      why: "It reads events plog saved: a .jsonl file from search, tail or feed, or the folder that holds it.",
      tries: [example],
    });
  }
  if (files.length === 0) {
    throw new UsageError({
      message: `${option} ${shown}: the folder has no .jsonl files.`,
      tries: [example],
    });
  }
  return files;
}

/** Each complete line of a file. The last one may be half-written by a running tail: see below. */
function* linesOf(file: string): Generator<{ line: string; ended: boolean }> {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    let rest: Buffer = Buffer.alloc(0);
    for (;;) {
      const n = readSync(fd, buf, 0, CHUNK, null);
      if (n === 0) break;
      let data = rest.length ? Buffer.concat([rest, buf.subarray(0, n)]) : buf.subarray(0, n);
      let nl = data.indexOf(10);
      while (nl !== -1) {
        yield { line: data.toString("utf8", 0, nl), ended: true };
        data = data.subarray(nl + 1);
        nl = data.indexOf(10);
      }
      rest = Buffer.from(data);
    }
    if (rest.length) yield { line: rest.toString("utf8"), ended: false };
  } finally {
    closeSync(fd);
  }
}

export interface SavedStats {
  /** Lines that aren't events (counted, never guessed at). */
  bad: number;
}

/**
 * The events of some files, in file order. A last line without its newline that isn't JSON yet is
 * a write in progress, and is skipped without being counted as bad.
 */
export function* savedEvents(
  files: readonly string[],
  stats: SavedStats,
): Generator<{ event: LogEvent; line: string }> {
  for (const file of files) {
    for (const { line, ended } of linesOf(file)) {
      if (line.trim() === "") continue;
      const parsed = parseJsonQuietly(line);
      if (parsed.ok && isPlainObject(parsed.value) && "payload" in parsed.value) {
        yield { event: parsed.value as LogEvent, line };
      } else if (ended) stats.bad++;
    }
  }
}

/** Reads a file another run is still writing: each call gives the events added since the last. */
export class Follower {
  private at = 0;
  private rest: Buffer = Buffer.alloc(0);
  constructor(private readonly file: string) {}

  read(onEvent: (event: LogEvent, line: string) => void): void {
    const fd = openSync(this.file, "r");
    try {
      const buf = Buffer.allocUnsafe(CHUNK);
      for (;;) {
        const n = readSync(fd, buf, 0, CHUNK, this.at);
        if (n === 0) return;
        this.at += n;
        let data = Buffer.concat([this.rest, buf.subarray(0, n)]);
        for (let nl = data.indexOf(10); nl !== -1; nl = data.indexOf(10)) {
          const line = data.toString("utf8", 0, nl);
          data = data.subarray(nl + 1);
          const parsed = parseJsonQuietly(line);
          if (parsed.ok && isPlainObject(parsed.value) && "payload" in parsed.value) {
            onEvent(parsed.value as LogEvent, line);
          }
        }
        this.rest = data;
      }
    } finally {
      closeSync(fd);
    }
  }
}
