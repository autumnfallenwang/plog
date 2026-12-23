import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ExitCode, PlogError, UsageError } from "./exit";
import { expandPath } from "./home";
import type { Io } from "./io";
import { isPlainObject, parseJsonQuietly } from "./json";
import { makeFolder, PRIVATE } from "./outfiles";
import { closest } from "./suggest";
import { utc, type WindowInput } from "./time";

/**
 * Marks: names for moments, kept in a file of their own beside the runs (ADR 0025), so an events
 * file holds only what the tenant sent. Any --from or --to takes `mark:<label>`.
 */

export interface Mark {
  label: string;
  at: string;
}

const PREFIX = "mark:";

export function marksFile(io: Io): string {
  return io.env.PLOG_MARKS
    ? expandPath(io.env.PLOG_MARKS, io)
    : join(io.cwd, "plog-out", "marks.jsonl");
}

export function readMarks(io: Io): Mark[] {
  const file = marksFile(io);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      const parsed = parseJsonQuietly(line);
      if (!parsed.ok || !isPlainObject(parsed.value)) return [];
      const { label, at } = parsed.value;
      return typeof label === "string" && typeof at === "string" ? [{ label, at }] : [];
    });
}

export function addMark(io: Io, label: string): { mark: Mark; before?: Mark } {
  const before = readMarks(io).findLast((m) => m.label === label);
  const mark = { label, at: utc(io.now()) };
  const file = marksFile(io);
  try {
    makeFolder(io, dirname(file));
    appendFileSync(file, `${JSON.stringify(mark)}\n`, { mode: PRIVATE });
  } catch (e) {
    throw new PlogError(ExitCode.Failure, {
      message: `can't write ${file} (${(e as NodeJS.ErrnoException).code ?? e}).`,
      tries: ["PLOG_MARKS=./marks.jsonl plog mark start"],
    });
  }
  return { mark, before };
}

/** The window as given, with each mark replaced by its time. */
export function withMarks(io: Io, w: WindowInput): WindowInput {
  return {
    since: w.since,
    from: timeOfMark(io, w.from, "--from"),
    to: timeOfMark(io, w.to, "--to"),
  };
}

export function timeOfMark(io: Io, text: string | undefined, option: string): string | undefined {
  if (!text?.startsWith(PREFIX)) return text;
  const label = text.slice(PREFIX.length);
  const marks = readMarks(io);
  const labels = [...new Set(marks.map((m) => m.label))];
  // A label with spaces needs quotes, so "step 3" is found as mark:step-3 too, if it's the only one.
  const plain = (s: string) => s.trim().replace(/[\s-]+/g, "-");
  const alike = labels.filter((l) => plain(l) === plain(label));
  const name = labels.includes(label) ? label : alike.length === 1 ? alike[0] : undefined;
  const found = marks.findLast((m) => m.label === name);
  if (found) return found.at;
  const guess = closest(label, labels);
  throw new UsageError({
    message: `${option} ${text}: there is no mark ${JSON.stringify(label)}${guess ? ` (did you mean ${guess}?)` : ""}.`,
    why: labels.length
      ? `Marks in ${marksFile(io)}: ${labels.slice(-10).join(", ")}.`
      : `No marks yet in ${marksFile(io)}; plog mark writes one.`,
    tries: [`plog mark ${/^[\w.-]+$/.test(label) ? label : JSON.stringify(label)}`],
  });
}
