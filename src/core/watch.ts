import {
  attribute,
  type ConfigChange,
  changeLine,
  isChangeEvent,
  isUnchanged,
  readChanges,
  sessionPeople,
} from "./changes";
import { levelOf, textOf, timeOf, valuesAt } from "./events";
import { LEVEL_WORDS, type Level, levelFilter } from "./filters";
import { isPlainObject } from "./json";
import type { LogEvent } from "./logapi";
import { causeOf, Miner, RecordReader, templateOf } from "./patterns";
import { durationText, goodGaps } from "./stats";
import { MINUTE_MS, SECOND_MS } from "./time";
import { type Condition, LATE_MS } from "./until";

/**
 * What plog watch says about a stream of events (ADR 0025). It knows no clock and no tenant: the
 * caller gives it events and the time, so a saved file plays through exactly like a live tail.
 */

export const WATCH_SOURCES = [
  "am-authentication",
  "am-core",
  "am-config",
  "idm-core",
  "idm-access",
  "idm-config",
  "environment-access",
];

const eq = (path: string, value: string) => `/payload/${path} eq "${value}"`;
const LOGIN = "AM-TREE-LOGIN-COMPLETED";

/** Only what watch reports: on a busy tenant a few events in a thousand (live). */
export function watchFilter(level: Level): string | undefined {
  const messages = levelFilter(level);
  if (!messages) return undefined;
  return [
    messages,
    eq("eventName", LOGIN),
    ...["AM-CONFIG-CHANGE", "AM-BOOT-JSON-UPDATED", "CONFIG"].map((n) => eq("eventName", n)),
    '/payload eq "OpenIDM ready"',
    '/payload/response/statusCode sw "5"',
    `((${["ENVIRONMENT", "ESV", "PROMO", "LOG"].map((n) => eq("eventName", `${n}-ACCESS-OUTCOME`)).join(" or ")}) and !(${eq("http/request/method", "GET")}))`,
  ].join(" or ");
}

/** The part of a filter that lets a condition's own events through, next to the user's -q. */
export function conditionFilter(c: Condition): string | undefined {
  const quote = (s: string) => `"${s.replace(/[\\"]/g, "\\$&")}"`;
  if (c.kind === "restart") {
    return `/payload eq "OpenIDM ready" or ${eq("eventName", "AM-BOOT-JSON-UPDATED")}`;
  }
  if (c.kind === "text") {
    return ["/payload", "/payload/message", "/payload/exception"]
      .map((p) => `${p} co ${quote(c.words)}`)
      .join(" or ");
  }
  if (c.name === "SUCCESSFUL" || c.name === "FAILED") return eq("eventName", LOGIN);
  if (c.name === "5xx") return '/payload/response/statusCode sw "5"';
  return undefined;
}

export type Kind =
  "SUM" | "NEW" | "CHANGE" | "RESTART" | "LOGINS" | "GAP" | "LATE" | "UNTIL" | "END";

export interface WatchLine {
  at: number;
  kind: Kind;
  text: string;
  /** For NEW: the message carries an exception. */
  cause?: boolean;
}

/** NEW lines on stdout in a minute: an agent may wake on each of them (ADR 0025). */
const NEW_A_MINUTE = 5;

/**
 * Keeps a storm of new patterns off stdout: the first ones of a minute, those with an exception
 * before the others, then one line that counts the rest. The caller's file gets every line.
 */
export class NewLimit {
  private since = Number.NEGATIVE_INFINITY;
  private shown = 0;
  private held = 0;

  constructor(private readonly where: string) {}

  /** The lines of a round to print now. */
  pick(lines: readonly WatchLine[], now: number): WatchLine[] {
    const rest = now - this.since >= MINUTE_MS ? this.rest(now) : [];
    const fresh = lines.filter((l) => l.kind === "NEW");
    if (fresh.length === 0) return [...rest, ...lines];
    if (this.shown + this.held === 0) this.since = now;
    const room = Math.max(0, NEW_A_MINUTE - this.shown);
    const kept = new Set(
      [...fresh].sort((a, b) => Number(b.cause ?? false) - Number(a.cause ?? false)).slice(0, room),
    );
    this.shown += kept.size;
    this.held += fresh.length - kept.size;
    return [...rest, ...lines.filter((l) => l.kind !== "NEW" || kept.has(l))];
  }

  /** Ends the minute: a line for the patterns that got none. */
  rest(now: number): WatchLine[] {
    const { held, since } = this;
    this.shown = 0;
    this.held = 0;
    if (held === 0) return [];
    const text = `${held} more new pattern${held === 1 ? "" : "s"} since ${time(since)}, in ${this.where}`;
    return [{ at: now, kind: "NEW", text }];
  }
}

interface Counts {
  logins: Map<string, number>;
  errors: Map<string, number>;
  warnings: number;
  new: number;
  "5xx": number;
  changes: number;
  other: number;
}
const none = (): Counts => ({
  logins: new Map(),
  errors: new Map(),
  warnings: 0,
  new: 0,
  "5xx": 0,
  changes: 0,
  other: 0,
});

/** A save's events can arrive over two polls, so a change is told once it has been quiet. */
const SETTLE_MS = 8 * SECOND_MS;
/** As in stats: this long without a good login while others fail is worth saying. */
const ERROR = new Set(LEVEL_WORDS.error);
const WARN = new Set(LEVEL_WORDS.warn.filter((w) => !ERROR.has(w) && w !== "CONFIG"));

export interface WatcherOptions {
  /** Messages of this level and worse are mined for new patterns. */
  level: Level;
  /** The user's own -q: then every other event is mined too, since they asked for it. */
  own: boolean;
  conditions: readonly Condition[];
}

export class Watcher {
  readonly miner = new Miner();
  readonly changes: ConfigChange[] = [];
  readonly outages: Array<{ from: number; to?: number; failed: number }> = [];
  readonly restart: { asked?: number; idm: number[]; am: number[] } = { idm: [], am: [] };
  readonly total = none();
  events = 0;
  /** When watching began; for a saved file, its first event. */
  start = 0;
  /** The condition met, and how. */
  met?: { condition: string; why: string };

  private recent = none();
  private lines: WatchLine[] = [];
  private readonly reader = new RecordReader();
  private readonly good: number[] = [];
  private readonly bad: number[] = [];
  private badSinceGood = 0;
  private readonly saves = new Map<string, { events: LogEvent[]; seen: number }>();
  private readonly people = new Map<string, string>();
  private readonly last = new Map<string, number>();
  /** For rates: when the things counted happened, as far back as the condition looks. */
  private readonly times = new Map<string, number[]>();
  private readonly found = new Map<string, string>();
  private readonly mined: Set<string>;

  constructor(private readonly o: WatcherOptions) {
    this.mined = new Set(LEVEL_WORDS[o.level === "all" ? "error" : o.level]);
    for (const c of o.conditions) if (c.kind === "count") this.times.set(c.name, []);
  }

  /** What was already going on: its error patterns are known, not new. */
  baseline(e: LogEvent): void {
    if (e.source !== "idm-access" && !this.o.own && !this.isMessage(e)) return;
    for (const r of this.reader.push(e)) this.miner.add(r, "baseline");
  }
  endBaseline(): void {
    for (const r of this.reader.flush()) this.miner.add(r, "baseline");
  }

  push(e: LogEvent, now: number): void {
    this.events++;
    const t = Number.isNaN(timeOf(e)) ? now : timeOf(e);
    this.look(e);
    const p = isPlainObject(e.payload) ? e.payload : {};
    if (p.eventName === LOGIN) {
      const result = String(p.result ?? "?");
      bump(this.total.logins, result);
      bump(this.recent.logins, result);
      this.note(result, t);
      if (result === "SUCCESSFUL") this.loggedIn(t);
      else {
        this.bad.push(t);
        this.badSinceGood++;
      }
      return;
    }
    if (isChangeEvent(e)) {
      const key = String(p.transactionId ?? `${e.source} ${e.timestamp}`);
      const save = this.saves.get(key) ?? { events: [], seen: now };
      save.events.push(e);
      save.seen = now;
      this.saves.set(key, save);
      return;
    }
    const [code] = valuesAt(p, ["response", "statusCode"]);
    if (e.source === "idm-access" && /^5\d\d$/.test(String(code))) this.count("5xx", t);
    else if (this.isMessage(e)) {
      const level = levelOf(e);
      if (level && ERROR.has(level)) {
        const source = e.source ?? "?";
        bump(this.total.errors, source);
        bump(this.recent.errors, source);
        this.note("errors", t);
      } else if (level && WARN.has(level)) this.count("warnings", t);
      else this.count("other", t);
    } else {
      this.count("other", t);
      if (!this.o.own) return;
    }
    this.mine(this.reader.push(e));
  }

  /** What happened since the last call, in time order. `end` settles what is still waiting. */
  tell(now: number, end = false): WatchLine[] {
    this.mine(this.reader.flush());
    for (const [key, s] of this.saves) {
      if (!end && now - s.seen < SETTLE_MS) continue;
      this.saves.delete(key);
      this.changed(s.events);
    }
    this.loginsFailing(end ? now : now - LATE_MS);
    const out = this.lines.sort((a, b) => a.at - b.at);
    this.lines = [];
    return out;
  }

  /** The counts since the last call as one line; undefined when they'd say nothing new. */
  sum(now: number): WatchLine | undefined {
    const { recent } = this;
    this.recent = none();
    // Changes and new patterns have had a line each already, so they don't make a SUM of their own.
    if (!countsText({ ...recent, changes: 0, new: 0 })) return undefined;
    return { at: now, kind: "SUM", text: countsText(recent) };
  }

  /** Whether an --until condition holds; the first one that does is kept in `met`. */
  check(now: number): boolean {
    for (const c of this.o.conditions) {
      const why = this.holds(c, now);
      if (why === undefined) continue;
      this.met = { condition: c.text, why };
      return true;
    }
    return false;
  }

  private holds(c: Condition, now: number): string | undefined {
    if (c.kind === "restart") {
      const after = this.restart.asked ?? Number.NEGATIVE_INFINITY;
      const idm = this.restart.idm.find((t) => t >= after);
      const am = this.restart.am.find((t) => t >= after);
      if (idm === undefined || am === undefined) return undefined;
      const asked = this.restart.asked;
      const took = (t: number) =>
        asked === undefined ? "" : ` (+${Math.round((t - asked) / MINUTE_MS)}m)`;
      return `IDM up at ${time(idm)}${took(idm)}, AM up at ${time(am)}${took(am)}`;
    }
    if (c.kind === "text") return this.found.get(c.words);
    if (c.kind === "absent") {
      const last = this.last.get(c.name);
      if (now - LATE_MS - (last ?? this.start) < c.for) return undefined;
      return last === undefined ? `none since ${time(this.start)}` : `the last at ${time(last)}`;
    }
    const times = this.times.get(c.name) ?? [];
    if (c.within === undefined) {
      if (times.length < c.min) return undefined;
      return `${times.length} since ${time(this.start)}, the last at ${time(times.at(-1) as number)}`;
    }
    times.sort((a, b) => a - b);
    for (let i = c.min - 1; i < times.length; i++) {
      const from = times[i - c.min + 1] as number;
      const to = times[i] as number;
      if (to - from < c.within) return `${c.min} from ${time(from)} to ${time(to)}`;
    }
    // Older ones can't be part of a later run of `min` within the span; late events still can.
    const keep = now - c.within - 5 * MINUTE_MS;
    const others = this.o.conditions.some(
      (x) => x !== c && x.kind === "count" && x.name === c.name,
    );
    if (!others)
      this.times.set(
        c.name,
        times.filter((t) => t >= keep),
      );
    return undefined;
  }

  private isMessage(e: LogEvent): boolean {
    if (textOf(e) !== undefined) return true;
    return isPlainObject(e.payload) && typeof e.payload.message === "string";
  }

  private count(name: "warnings" | "5xx" | "changes" | "new" | "other", t: number): void {
    this.total[name]++;
    this.recent[name]++;
    this.note(name, t);
  }

  private note(name: string, t: number): void {
    if (t > (this.last.get(name) ?? Number.NEGATIVE_INFINITY)) this.last.set(name, t);
    this.times.get(name)?.push(t);
  }

  private look(e: LogEvent): void {
    for (const c of this.o.conditions) {
      if (c.kind !== "text" || this.found.has(c.words)) continue;
      const p = e.payload;
      const said = isPlainObject(p) ? [p.message, p.exception] : [p];
      const words = c.words.toLowerCase();
      if (said.some((s) => typeof s === "string" && s.toLowerCase().includes(words))) {
        this.found.set(c.words, `in ${e.source} at ${time(timeOf(e))}`);
      }
    }
  }

  private mine(records: ReturnType<RecordReader["push"]>): void {
    for (const r of records) {
      const fits = r.level !== undefined && this.mined.has(r.level);
      if (!fits && !this.o.own && r.source !== "idm-access") continue;
      const { pattern, isNew } = this.miner.add(r);
      if (!isNew || !pattern) continue;
      const t = Date.parse(r.time);
      this.count("new", t);
      const cause = causeOf(pattern);
      const who = r.logger ? `${r.logger.split(".").at(-1)}: ` : "";
      const words = templateOf(pattern);
      const why = cause && !words.includes(cause) ? ` (cause: ${cause})` : "";
      const id = r.txid ? ` txid ${r.txid}` : "";
      this.lines.push({
        at: t,
        kind: "NEW",
        cause: cause !== undefined,
        text: `${r.source} ${r.level ? `${r.level} ` : ""}${who}${clip(words, 220)}${clip(why, 160)}${id}`,
      });
    }
  }

  private changed(events: readonly LogEvent[]): void {
    const { changes, starts } = readChanges(events);
    for (const [s, who] of sessionPeople(events)) this.people.set(s, who);
    attribute(changes, this.people);
    for (const c of changes) {
      const at = Date.parse(c.at);
      this.changes.push(c);
      // Most of what the journey editor saves is the same as before (live): not worth a line.
      if (isUnchanged(c)) continue;
      const restart = c.type === "restart" && !c.flags.some((f) => f.startsWith("failed"));
      if (restart) this.restart.asked = at;
      else this.count("changes", at);
      this.lines.push({
        at,
        kind: restart ? "RESTART" : "CHANGE",
        text: restart ? `asked for by ${c.by}` : changeLine(c),
      });
    }
    for (const [name, list] of [
      ["IDM", starts.idm],
      ["AM", starts.am],
    ] as const) {
      for (const at of list) {
        this.restart[name === "IDM" ? "idm" : "am"].push(at);
        const asked = this.restart.asked;
        const took =
          asked !== undefined && at >= asked
            ? ` (+${durationText(at - asked)})`
            : ", not asked for here";
        this.lines.push({ at, kind: "RESTART", text: `an ${name} instance is up${took}` });
      }
    }
  }

  /** Bad logins with no good one in between, by the rule stats uses. */
  private loginsFailing(until: number): void {
    const open = this.outages.at(-1);
    if (open && open.to === undefined) {
      open.failed = this.bad.filter((t) => t > open.from).length;
      return;
    }
    if (this.badSinceGood < 3) return;
    const seen = this.bad.filter((t) => t <= until);
    const [gap] = goodGaps(this.good, seen, "SUCCESSFUL", this.start, until).slice(-1);
    if (!gap || Date.parse(gap.to) < until) return;
    const from = Date.parse(gap.from);
    const failed = seen.filter((t) => t > from).length;
    this.outages.push({ from, failed });
    this.lines.push({
      at: until,
      kind: "LOGINS",
      text: `no SUCCESSFUL for ${durationText(until - from)} while ${failed} others came (since ${time(from)})`,
    });
  }

  private loggedIn(t: number): void {
    this.good.push(t);
    this.badSinceGood = 0;
    const open = this.outages.at(-1);
    if (!open || open.to !== undefined || t <= open.from) return;
    open.to = t;
    open.failed = this.bad.filter((b) => b > open.from && b < t).length;
    this.lines.push({
      at: t,
      kind: "LOGINS",
      text: `working again after ${durationText(t - open.from)} (${open.failed} others came meanwhile)`,
    });
  }
}

function bump(m: Map<string, number>, k: string): void {
  m.set(k, (m.get(k) ?? 0) + 1);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 11:14:38Z. A watch longer than a day repeats times; watch.json has the dates. */
export function time(ms: number): string {
  return Number.isNaN(ms) ? "?" : `${new Date(ms).toISOString().slice(11, 19)}Z`;
}

export function countsText(c: Counts): string {
  const n = (x: number) => x.toLocaleString("en-US");
  const list = (m: Map<string, number>) =>
    [...m].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${n(v)}`);
  const parts: string[] = [];
  if (c.logins.size) parts.push(`logins ${list(c.logins).join(", ")}`);
  if (c.errors.size) parts.push(`errors ${list(c.errors).join(", ")}`);
  if (c.new) parts.push(`new patterns ${n(c.new)}`);
  if (c.warnings) parts.push(`warnings ${n(c.warnings)}`);
  if (c["5xx"]) parts.push(`IDM 5xx ${n(c["5xx"])}`);
  if (c.changes) parts.push(`changes ${n(c.changes)}`);
  if (c.other) parts.push(`other ${n(c.other)}`);
  return parts.join(" | ");
}

export function countsOf(c: Counts) {
  const map = (m: Map<string, number>) => Object.fromEntries([...m].sort((a, b) => b[1] - a[1]));
  return {
    logins: map(c.logins),
    errors: map(c.errors),
    warnings: c.warnings,
    new_patterns: c.new,
    idm_5xx: c["5xx"],
    changes: c.changes,
    other: c.other,
  };
}
