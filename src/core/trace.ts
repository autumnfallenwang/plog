import {
  deedOf,
  describeEvent,
  failedQuietly,
  headerLogger,
  levelOf,
  lineKind,
  textOf,
  timeOf,
  txidOf,
  valuesAt,
} from "./events";
import { LEVEL_WORDS } from "./filters";
import { isPlainObject } from "./json";
import type { LogEvent } from "./logapi";
import { rootCause } from "./patterns";

/**
 * One transaction as a timeline (ADR 0024): every source's events in order, what matters on its
 * own line, the debug lines between them folded into counts.
 */

/**
 * What every part of a transaction shares. AM hands its id on with a suffix (<id>/0/1), a
 * browser's later requests count on from the first (<uuid>-12, <uuid>-request-3), and a W3C trace
 * parent (00-<trace>-<span>-01) names the trace in its second part.
 */
export function transactionRoot(id: string): string {
  const first = id.trim().split("/", 1)[0] as string;
  const w3c = /^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/i.exec(first);
  if (w3c) return w3c[1] as string;
  return first.replace(/^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})-(?:request-)?\d+$/i, "$1");
}

/** What a line is about, most telling first; the order decides what a full timeline keeps. */
export type Weight = "error" | "result" | "request" | "step" | "warning" | "detail";
const KEEP: readonly Weight[] = ["error", "result", "request", "warning", "step"];

export interface TraceLine {
  time: number;
  source: string;
  weight: Weight;
  text: string;
  level?: string;
  logger?: string;
}

const ERROR = new Set(LEVEL_WORDS.error);
const WARN = new Set(LEVEL_WORDS.warn);

export function traceLine(e: LogEvent): TraceLine {
  const level = levelOf(e);
  const source = e.source ?? "?";
  const base = { time: timeOf(e), source, level };
  const text = textOf(e);
  const p = isPlainObject(e.payload) ? e.payload : {};
  const message = typeof p.message === "string" && p.message.trim() !== "";
  const debug = text !== undefined || (message && !deedOf(e));
  if (debug) {
    const logger = typeof p.logger === "string" ? p.logger : text ? headerLogger(text) : undefined;
    const weight: Weight =
      level && ERROR.has(level) ? "error" : level && WARN.has(level) ? "warning" : "detail";
    const cause = typeof p.exception === "string" ? rootCause(p.exception) : undefined;
    const said = describeEvent(e);
    const name = logger ? `${shortLogger(logger)}: ` : "";
    return {
      ...base,
      weight: text !== undefined && lineKind(text) === "header" ? "detail" : weight,
      logger,
      text: `${level ? `${level} ` : ""}${name}${said}${cause && !said.includes(cause) ? ` (root cause: ${cause})` : ""}`,
    };
  }
  const name = String(p.eventName ?? "");
  const [elapsed] = valuesAt(p, ["response", "elapsedTime"]);
  const took = typeof elapsed === "number" ? ` (${elapsed} ms)` : "";
  const weight: Weight = failedQuietly(e)
    ? "error"
    : /ATTEMPT$/.test(name)
      ? "detail"
      : /TREE-LOGIN-COMPLETED$/.test(name)
        ? "result"
        : isPlainObject(p.http)
          ? "request"
          : "step";
  return { ...base, weight, text: `${describeEvent(e)}${took}` };
}

/** The part of a logger's name that says what it is: a class name, or a script's own name. */
export function shortLogger(logger: string): string {
  const script = /^scripts\.(\w+)\.[0-9a-f-]{36}\.?(?:\((.+)\))?/i.exec(logger);
  if (script) return `script ${script[2] ?? script[1]}`;
  return logger.split(".").at(-1) as string;
}

export interface Timeline {
  lines: string[];
  /** Lines worth showing that didn't fit. */
  leftOut: number;
}

/** 11:14:38.101, UTC; the summary's window has the date. */
export function clock(ms: number): string {
  return Number.isNaN(ms) ? "??:??:??.???" : new Date(ms).toISOString().slice(11, 23);
}

export function lineText(l: TraceLine, width = 240): string {
  const text = l.text.length > width ? `${l.text.slice(0, width)}…` : l.text;
  return `${clock(l.time)} ${l.source}  ${text}`;
}

/**
 * At most `max` lines: the ones that say something, then as many counts of folded debug lines as
 * still fit. Lines that repeat right after each other are shown once with a count.
 */
export function timeline(all: readonly TraceLine[], max: number): Timeline {
  const kept = new Set<TraceLine>();
  let leftOut = 0;
  const merged: Array<{ line: TraceLine; n: number }> = [];
  let last: TraceLine | undefined;
  for (const line of all) {
    if (line.weight === "detail") continue;
    if (last && last.text === line.text && last.source === line.source) {
      (merged.at(-1) as { n: number }).n++;
    } else merged.push({ line, n: 1 });
    last = line;
  }
  for (const w of KEEP) {
    for (const m of merged) {
      if (m.line.weight !== w) continue;
      if (kept.size < max) kept.add(m.line);
      else leftOut++;
    }
  }
  const repeats = new Map(merged.map((m) => [m.line, m.n]));

  const out: Array<string | { folded: TraceLine[] }> = [];
  let folded: TraceLine[] = [];
  const flush = () => {
    if (folded.length) out.push({ folded });
    folded = [];
  };
  for (const line of all) {
    if (kept.has(line)) {
      flush();
      const n = repeats.get(line) ?? 1;
      out.push(`${lineText(line)}${n > 1 ? ` ×${n}` : ""}`);
    } else if (line.weight === "detail") folded.push(line);
  }
  flush();
  // Counts of debug lines are the first to go when there is no room for all of them.
  let room = max - kept.size;
  const lines = out.flatMap((o) => {
    if (typeof o === "string") return [o];
    if (room <= 0) return [];
    room--;
    return [foldText(o.folded)];
  });
  return { lines, leftOut };
}

function foldText(lines: readonly TraceLine[]): string {
  const by = new Map<string, number>();
  for (const l of lines) {
    const k = l.logger ? shortLogger(l.logger) : l.source;
    by.set(k, (by.get(k) ?? 0) + 1);
  }
  const top = [...by].sort((a, b) => b[1] - a[1]);
  const names = top.slice(0, 3).map(([k, n]) => (n > 1 ? `${k} ×${n}` : k));
  const more = top.length > 3 ? `, ${top.length - 3} more` : "";
  const one = lines.length === 1 ? "line" : "lines";
  return `${clock((lines[0] as TraceLine).time)} …  ${lines.length} quieter ${one}: ${names.join(", ")}${more}`;
}

export interface TraceFacts {
  ids: string[];
  journeys: Array<{ at: string; journey: string; result: string; reason?: string }>;
}

/** The transaction ids seen and how each journey ended. */
export function traceFacts(events: readonly LogEvent[]): TraceFacts {
  const ids = new Set<string>();
  const journeys: TraceFacts["journeys"] = [];
  const text = (v: unknown) => (v === undefined || v === null ? undefined : String(v));
  for (const e of events) {
    const id = txidOf(e);
    if (id) ids.add(id);
    const p = isPlainObject(e.payload) ? e.payload : {};
    if (p.eventName !== "AM-TREE-LOGIN-COMPLETED") continue;
    const info = (k: string) => text(valuesAt(p, ["entries", "info", ...k.split("/")])[0]);
    const reason = info("nodeExtraLogging/failureReason");
    journeys.push({
      at: String(e.timestamp),
      journey: info("treeName") ?? "?",
      result: String(p.result ?? "?"),
      ...(reason ? { reason } : {}),
    });
  }
  return { ids: [...ids], journeys };
}
