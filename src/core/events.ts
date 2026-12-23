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

/** An audit event whose fields, not its message, say what happened (ADR 0034). */
export interface Deed {
  /** In one line: `PATCH managed/user/<id> [mail]`, `sync <mapping> CREATE (ABSENT)`. */
  text: string;
  /** The same for patterns: a record by its type, without the fields that changed. */
  template: string;
  /** What two events must share to be one pattern. */
  kind: string;
  failed: boolean;
}

/** managed/user/<id>, internal/role/<id>, system/ldap/account/<id>: the part before the id. */
const RECORD = /^((?:managed|internal)\/[^/]+|system\/[^/]+\/[^/]+)\/.+$/s;

/**
 * What was done to an object (idm-activity, the config sources), or what a sync did (idm-sync,
 * idm-recon). Their message is empty, or repeats the operation, unless something went wrong.
 */
export function deedOf(e: LogEvent): Deed | undefined {
  const p = e.payload;
  if (!isPlainObject(p) || typeof p.logger === "string") return undefined;
  const operation = str(p.operation);
  const object = str(p.objectId);
  const mapping = str(p.mapping);
  if (!operation && !object && !mapping) return undefined;
  const name = str(p.eventName);
  const status = pick(p, "status", "result", "response/status");
  const failed = status !== undefined && !/^SUCCESS/i.test(status);
  const message = typeof p.message === "string" ? firstLine(p.message.trim()) : "";
  const more = message && message.toLowerCase() !== operation?.toLowerCase() ? message : undefined;
  const end = (line: string) => (more ? `${line}: ${more}` : line);
  const outcome = failed ? `→ ${status}` : undefined;
  if (mapping) {
    const situation = str(p.situation);
    const did = [mapping, str(p.action), situation && `(${situation})`, outcome];
    const line = words(name ?? "sync", ...did);
    return { text: end(line), template: end(line), kind: line, failed };
  }
  // IDM's name for these events, activity, says no more than the source does.
  const what = words(name === "activity" ? undefined : name, operation);
  const type = object?.replace(RECORD, "$1/<id>");
  const fields = Array.isArray(p.changedFields) ? p.changedFields.map(String).join(",") : "";
  const text = end(words(what, object, fields && `[${fields}]`, outcome));
  if (type === object) return { text, template: text, kind: words(what, outcome), failed };
  const line = words(what, type, outcome);
  return { text, template: end(line), kind: line, failed };
}

/** Whether a request was answered with a 5xx: the server's own failure. */
export function serverError(e: LogEvent): boolean {
  return /^5\d\d$/.test(pick(e.payload, "response/statusCode") ?? "");
}

/** Whether an event reports a failure that its level, INFO, doesn't show (ADR 0034). */
export function failedQuietly(e: LogEvent): boolean {
  return serverError(e) || deedOf(e)?.failed === true;
}

/**
 * What an event says, in one line: its message (with the exception's first line), or for audit
 * and access events, which have none, their own facts: the journey and its result, the node and
 * its outcome, the request and its status, the object and what was done to it, the sync.
 */
export function describeEvent(e: LogEvent): string {
  const text = textOf(e);
  if (text !== undefined) return firstLine(withoutLevel(text));
  const p = e.payload;
  if (!isPlainObject(p)) return "";
  const message = typeof p.message === "string" ? p.message.trim() : "";
  const said = deedOf(e)?.text ?? firstLine(message);
  const cause = typeof p.exception === "string" ? firstLine(p.exception) : "";
  if (said) return cause && !message.includes(cause) ? `${said} ← ${cause}` : said;
  if (cause) return cause;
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
  const operation = pick(p, "request/operation");
  if (operation) return words(name, operation, status && `→ ${status}`);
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
