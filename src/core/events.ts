import { TEXT_SOURCES } from "./filters";
import { isPlainObject } from "./json";
import type { LogEvent } from "./logapi";

/**
 * Reading events whatever their shape: JSON payloads (AM, IDM, WS audit and debug logs),
 * environment-access's own names (severity, http), and idm-core's text lines (Java logging). Used
 * by every analysis command (ADR 0023); nothing here changes an event.
 */

/** idm-core's header line: "[47] Dec 21, 2026 6:00:00.000 PM <logger> <method>". */
const HEADER = /^\[\d+\] \w{3} \d{1,2}, \d{4} \d{1,2}:\d{2}:\d{2}\.\d+ [AP]M (\S+)(?: (\S+))?/;
const LEVEL_LINE = /^(SEVERE|WARNING|INFO|CONFIG|FINE|FINER|FINEST): ?/;

export type LineKind = "header" | "level" | "continuation";

/** What an idm-core line is: a record's header, its level line, or more of the record. */
export function lineKind(text: string): LineKind {
  if (HEADER.test(text)) return "header";
  return LEVEL_LINE.test(text) ? "level" : "continuation";
}

/** The logger a header line names. */
export function headerLogger(text: string): string | undefined {
  return HEADER.exec(text)?.[1];
}

/** A record's text without the level it starts with. */
export function withoutLevel(text: string): string {
  return text.replace(LEVEL_LINE, "");
}

/** The text of a text/plain event, or undefined for a JSON one. */
export function textOf(e: LogEvent): string | undefined {
  return typeof e.payload === "string" ? e.payload : undefined;
}

/**
 * Values at a path of segments; arrays are searched without an index, as the tenant's filters do
 * (/payload/entries/info/treeName).
 */
export function valuesAt(root: unknown, path: readonly string[]): unknown[] {
  let current: unknown[] = [root];
  for (const seg of path) {
    current = current.flatMap((c) => {
      if (!isPlainObject(c) || !Object.hasOwn(c, seg)) return [];
      const v = c[seg];
      return Array.isArray(v) ? v : [v];
    });
  }
  return current;
}

/** The level word an event carries, in upper case: ERROR, WARNING, INFO… */
export function levelOf(e: LogEvent): string | undefined {
  const text = textOf(e);
  if (text !== undefined) return LEVEL_LINE.exec(text)?.[1];
  const p = e.payload;
  if (!isPlainObject(p)) return undefined;
  const level = p.level ?? p.severity;
  return typeof level === "string" ? level.toUpperCase() : undefined;
}

export function txidOf(e: LogEvent): string | undefined {
  const p = e.payload;
  return isPlainObject(p) && typeof p.transactionId === "string" ? p.transactionId : undefined;
}

export function timeOf(e: LogEvent): number {
  return typeof e.timestamp === "string" ? Date.parse(e.timestamp) : Number.NaN;
}

/** A field name as --group takes it, made a path: result, response/status, /payload/level. */
export function fieldPath(name: string): string[] {
  if (name.startsWith("/")) return name.slice(1).split("/");
  return ["payload", ...name.split("/")];
}

/** One field's value as text, for grouping; undefined when the event doesn't have it. */
export function fieldText(e: LogEvent, name: string): string | undefined {
  if (name === "source") return e.source;
  if (name === "level") return levelOf(e);
  const [first] = valuesAt(e, fieldPath(name));
  if (first === undefined || first === null || first === "") return undefined;
  return typeof first === "object" ? JSON.stringify(first) : String(first);
}

/**
 * Whether an event belongs to one of the requested sources: *-everything holds its family, and
 * environment-access returns events whose own source reads log-access or esv-access (live).
 */
export function inSources(e: LogEvent, requested: readonly string[]): boolean {
  const s = e.source ?? "";
  const family = s.split("-")[0];
  return requested.some(
    (r) =>
      r === s ||
      (r === `${family}-everything` && r !== "environment-everything") ||
      (r === "environment-access" && (s === "log-access" || s === "esv-access")),
  );
}

/** Whether a source, as requested, holds text events. */
export function holdsText(source: string): boolean {
  return TEXT_SOURCES.has(source) || source === "idm-everything";
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : typeof v === "number" ? String(v) : undefined;

/** The first string among some paths under an object. */
function pick(root: unknown, ...paths: string[]): string | undefined {
  for (const p of paths) {
    for (const v of valuesAt(root, p.split("/"))) {
      const s = str(v);
      if (s !== undefined) return s;
    }
  }
  return undefined;
}

function pathOnly(url: string): string {
  return url.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/s, "");
}

const words = (...parts: Array<string | undefined>) => parts.filter(Boolean).join(" ");

/**
 * What an event says, in one line: its message (with the exception's first line), or for audit
 * and access events, which have none, their own facts: the journey and its result, the node and
 * its outcome, the request and its status, the object and what was done to it.
 */
export function describeEvent(e: LogEvent): string {
  const text = textOf(e);
  if (text !== undefined) return firstLine(withoutLevel(text));
  const p = e.payload;
  if (!isPlainObject(p)) return "";
  if (typeof p.message === "string") {
    const cause = typeof p.exception === "string" ? firstLine(p.exception) : undefined;
    const said = firstLine(p.message);
    return cause && !p.message.includes(cause) ? `${said} ← ${cause}` : said;
  }
  const name = str(p.eventName);
  const info = "entries/info";
  const node = pick(p, `${info}/displayName`, `${info}/nodeType`);
  const outcome = pick(p, `${info}/nodeOutcome`);
  const tree = pick(p, `${info}/treeName`);
  const status = pick(p, "result", "response/status");
  if (node) return words(name, tree, node, "→", outcome ?? status ?? "?");
  if (tree)
    return words(name, tree, "→", status, pick(p, `${info}/nodeExtraLogging/failureReason`));
  const task = pick(p, "request/detail/taskName");
  if (task) return words("scheduled task", task, "→", status);
  const method = pick(p, "http/request/method");
  const url = pick(p, "http/request/path");
  const code = pick(p, "response/statusCode");
  if (method || url) {
    const answer = code ?? status;
    const why = pick(p, "response/detail/reason");
    return words(name, method, url && pathOnly(url), answer && `→ ${answer}`, why && `(${why})`);
  }
  const object = pick(p, "objectId");
  const operation = pick(p, "operation", "request/operation");
  if (object || operation) {
    const fields = Array.isArray(p.changedFields) ? p.changedFields.map(String).join(",") : "";
    return words(name, operation, object, fields && `[${fields}]`, status && `→ ${status}`);
  }
  return words(
    name,
    pick(p, "component"),
    pick(p, `${info}/authIndexValue`),
    status && `→ ${status}`,
  );
}

export function firstLine(s: string): string {
  return (s.split(/\r?\n/, 1)[0] ?? "").trim();
}
