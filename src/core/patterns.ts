import {
  deedOf,
  describeEvent,
  firstLine,
  headerLogger,
  levelOf,
  lineKind,
  textOf,
  txidOf,
  withoutLevel,
} from "./events";
import { isPlainObject } from "./json";
import type { LogEvent } from "./logapi";

/**
 * Message templates for plog patterns and plog watch (ADR 0023): the Drain approach (group by
 * length, merge what is similar enough, replace the words that differ), written for PAIC's logs.
 * Ids, numbers, hosts and tokens are masked before comparing, so most messages match outright.
 */

/** One message, whatever event or events carried it. */
export interface LogRecord {
  source: string;
  level?: string;
  logger?: string;
  text: string;
  /** The root exception, when there is one: the last "Caused by:" of a trace. */
  cause?: string;
  time: string;
  txid?: string;
  /** What another message must share to be the same pattern, however alike the words are. */
  kind?: string;
}

/** The deepest cause of a stack trace, or its first line. */
export function rootCause(trace: string): string {
  const causes = trace.match(/^Caused by: .*$/gm);
  return firstLine(causes ? (causes.at(-1) as string).slice("Caused by: ".length) : trace);
}

/** A message in one line: its first line, with the next one when the first only introduces it. */
function headline(message: string): string {
  const lines = message
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const [first = "", second] = lines;
  return second !== undefined && first.endsWith(":") ? `${first} ${second}` : first;
}

/**
 * Turns events into messages. A JSON event is one message. idm-core writes a record as several
 * text events (a header that names the logger, a level line, then causes), so those are held
 * until the next record starts; call flush() at the end.
 */
export class RecordReader {
  private pending: LogRecord | undefined;
  private complete = false;

  push(e: LogEvent): LogRecord[] {
    const text = textOf(e);
    const source = e.source ?? "?";
    const time = typeof e.timestamp === "string" ? e.timestamp : "";
    if (text === undefined) {
      const p = isPlainObject(e.payload) ? e.payload : {};
      const message = typeof p.message === "string" ? headline(p.message) : "";
      const deed = deedOf(e);
      const trace = typeof p.exception === "string" ? p.exception : undefined;
      return [
        {
          source,
          level: levelOf(e),
          logger: typeof p.logger === "string" ? p.logger : undefined,
          text: deed?.template ?? (message || describeEvent(e)),
          cause: trace ? rootCause(trace) : undefined,
          time,
          txid: txidOf(e),
          kind: deed?.kind,
        },
      ];
    }
    const kind = lineKind(text);
    if (kind === "header") {
      const done = this.flush();
      this.pending = { source, logger: headerLogger(text), text: "", time };
      return done;
    }
    if (kind === "level") {
      const done = this.pending && !this.complete ? [] : this.flush();
      const r = this.pending ?? { source, text: "", time };
      r.level = levelOf(e);
      r.text = headline(withoutLevel(text));
      if (/^Caused by: /m.test(text)) r.cause = rootCause(text);
      this.pending = r;
      this.complete = true;
      return done;
    }
    // More of a record: only its cause matters. A fragment of a split JSON event is no message.
    if (this.pending && source === this.pending.source) {
      this.pending.cause = rootCause(text);
    }
    return [];
  }

  flush(): LogRecord[] {
    const r = this.pending;
    this.pending = undefined;
    const done = this.complete && r ? [r] : [];
    this.complete = false;
    return done;
  }
}

const MASKS: ReadonlyArray<[RegExp, string]> = [
  [/\beyJ[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]*){0,4}/g, "<jwt>"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, "<email>"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-\d+)?(?:\/\d+)*\b/gi, "<id>"],
  [/\bhttps?:\/\/[^\s/"'<>)\]]+/g, "<host>"],
  [/\?[\w.%-]+=[^\s"'<>)\]]*/g, "?<query>"],
  [/\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?/g, "<time>"],
  [/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "<ip>"],
  [/\b0x[0-9a-f]+\b|@[0-9a-f]{6,8}\b/gi, "<hex>"],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}\b/gi, "<hex>"],
  [/(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{20,}(?![\w-])/g, "<token>"],
  // A status after "→" (an audit event's result) is what the pattern is about, so it stays.
  [/(?<![\p{L}\d_])(?<!→ )\d+(?:[.,]\d+)*/gu, "<n>"],
];

const MAX_KEYS = 6;

/**
 * JSON inside a message becomes `<json:key,key>`: its values change with every message, its keys
 * say what it is. JSON cut off by the end of the message counts too.
 */
export function maskJson(text: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const start = text.slice(at).search(/\{\s*\\?"|\[\s*\{/);
    if (start === -1) return out + text.slice(at);
    out += text.slice(at, at + start);
    at += start;
    const keys: string[] = [];
    let depth = 0;
    let i = at;
    let quoted: number | undefined;
    for (; i < text.length; i++) {
      const c = text[i];
      if (quoted !== undefined) {
        if (c === "\\") i++;
        else if (c === '"') {
          const isKey = /^\s*:/.test(text.slice(i + 1, i + 10));
          if (isKey && depth <= 2 && keys.length < MAX_KEYS) keys.push(text.slice(quoted, i));
          quoted = undefined;
        }
      } else if (c === '"') quoted = i + 1;
      else if (c === "{" || c === "[") depth++;
      else if ((c === "}" || c === "]") && --depth === 0) break;
    }
    const names = [...new Set(keys)].filter((k) => /^[\w.$-]{1,40}$/.test(k));
    out += names.length ? `<json:${names.join(",")}>` : "<json>";
    at = i + 1;
  }
}

/** The variable parts of a message replaced by what they are. */
export function normalise(text: string): string {
  let s = maskJson(text.length > 1000 ? text.slice(0, 1000) : text);
  for (const [re, to] of MASKS) s = s.replace(re, to);
  return s;
}

/** Words, with a quoted phrase or a bracketed list as one, so their length doesn't matter. */
export function tokens(text: string): string[] {
  return text.match(/["'][^"']{0,200}["'][:,.;)]*(?=\s|$)|\[[^\]]{0,500}\]\S*|\S+/g) ?? [];
}

export const ANY = "<*>";
/** Two messages that name different exceptions are never the same pattern. */
const EXCEPTION = /^[\w.$]+(?:Exception|Error)\b/;

export interface Pattern {
  source: string;
  level?: string;
  logger?: string;
  words: string[];
  causes: Map<string, number>;
  count: number;
  first: string;
  last: string;
  txid?: string;
  /** Times the same pattern was seen in the baseline. */
  baseline: number;
}

export function templateOf(p: Pattern): string {
  return p.words.join(" ");
}

/** The commonest root cause, as a template. */
export function causeOf(p: Pattern): string | undefined {
  let best: string | undefined;
  for (const [c, n] of p.causes) if (best === undefined || n > (p.causes.get(best) ?? 0)) best = c;
  return best;
}

/** Those with an exception first, then the frequent ones: what a person would look at first. */
export function byWeight(a: Pattern, b: Pattern): number {
  return Number(b.causes.size > 0) - Number(a.causes.size > 0) || b.count - a.count;
}

const MAX_PATTERNS = 5000;
const MAX_CAUSES = 20;

export class Miner {
  private readonly groups = new Map<string, Pattern[]>();
  readonly all: Pattern[] = [];
  /** Messages that came after MAX_PATTERNS were found and matched none of them. */
  overflow = 0;

  /** Counts a message; returns its pattern, and whether this is the first message of it. */
  add(
    r: LogRecord,
    phase: "window" | "baseline" = "window",
  ): { pattern?: Pattern; isNew: boolean } {
    const words = tokens(normalise(r.text));
    const key = [r.source, r.level, r.logger, r.kind, words.length].join("\t");
    let group = this.groups.get(key);
    if (!group) {
      group = [];
      this.groups.set(key, group);
    }
    let pattern: Pattern | undefined;
    let best = 0;
    for (const p of group) {
      const s = similarity(p.words, words);
      if (s > best) {
        best = s;
        pattern = p;
      }
    }
    // More than half the words must be the same, so two-word messages never merge.
    let isNew = false;
    if (!pattern || best <= 0.5) {
      if (this.all.length >= MAX_PATTERNS) {
        this.overflow++;
        return { isNew: false };
      }
      isNew = true;
      pattern = {
        source: r.source,
        level: r.level,
        logger: r.logger,
        words,
        causes: new Map(),
        count: 0,
        first: r.time,
        last: r.time,
        baseline: 0,
      };
      group.push(pattern);
      this.all.push(pattern);
    } else if (best < 1) {
      pattern.words = pattern.words.map((w, i) => (w === words[i] ? w : ANY));
    }
    if (phase === "baseline") {
      pattern.baseline++;
      return { pattern, isNew };
    }
    if (pattern.count === 0) {
      pattern.first = r.time;
      pattern.last = r.time;
    }
    pattern.count++;
    if (r.time < pattern.first) pattern.first = r.time;
    if (r.time > pattern.last) pattern.last = r.time;
    pattern.txid ??= r.txid;
    if (r.cause) {
      const cause = normalise(r.cause);
      if (pattern.causes.has(cause) || pattern.causes.size < MAX_CAUSES) {
        pattern.causes.set(cause, (pattern.causes.get(cause) ?? 0) + 1);
      }
    }
    return { pattern, isNew };
  }

  /** Patterns seen in the window, most frequent first. */
  ranked(): Pattern[] {
    return this.all
      .filter((p) => p.count > 0)
      .sort((a, b) => b.count - a.count || a.first.localeCompare(b.first));
  }
}

/** The share of words that are the same; 0 when the two name different exceptions. */
function similarity(template: readonly string[], words: readonly string[]): number {
  if (template.length === 0) return 1;
  let same = 0;
  for (const [i, t] of template.entries()) {
    const w = words[i] as string;
    if (t === w) same++;
    else if (EXCEPTION.test(t) || EXCEPTION.test(w)) return 0;
    else if (t === ANY) same += 0.5;
  }
  return same / template.length;
}

/** `scripts.*,org.example.Widget` as a test on a logger name. */
export function loggerMatcher(list: string): (logger: string | undefined) => boolean {
  const res = list
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => new RegExp(`^${s.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`));
  return (logger) => logger !== undefined && res.some((re) => re.test(logger));
}
