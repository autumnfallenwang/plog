import { type ConfigChange, changeLine, isUnchanged, type Restart } from "./changes";
import { fieldText, timeOf } from "./events";
import type { LogEvent } from "./logapi";
import { causeOf, type Pattern, templateOf } from "./patterns";
import { durationText, goodGaps } from "./stats";
import { MINUTE_MS } from "./time";

/**
 * What plog incident says (ADR 0025): facts from the logs in the order they happened. It names
 * what came before what, never a cause.
 */

export interface Outage {
  /** The last success before it, or the start of what was read. */
  from: number;
  /** The first success after it, or the end of the window. */
  to: number;
  /** Whether a success ended it. */
  recovered: boolean;
  /** Whether a success came before it. */
  known: boolean;
  firstFailure: number;
  failed: number;
  /** `Login (reason)` with counts, most first. */
  journeys: Array<[string, number]>;
}

export interface Logins {
  /** Results in the window, and in the time before it. */
  window: Map<string, number>;
  before: Map<string, number>;
  outages: Outage[];
}

const GOOD = "SUCCESSFUL";

export function readLogins(
  events: readonly LogEvent[],
  t: { context: number; from: number; to: number },
): Logins {
  const r: Logins = { window: new Map(), before: new Map(), outages: [] };
  const good: number[] = [];
  const bad: Array<{ at: number; what: string }> = [];
  for (const e of events) {
    const at = timeOf(e);
    const result = fieldText(e, "result") ?? "?";
    bump(at < t.from ? r.before : r.window, result);
    if (result === GOOD) good.push(at);
    else {
      const reason = fieldText(e, "entries/info/nodeExtraLogging/failureReason");
      const tree = fieldText(e, "entries/info/treeName") ?? "?";
      bad.push({ at, what: reason ? `${tree} (${reason})` : tree });
    }
  }
  good.sort((a, b) => a - b);
  bad.sort((a, b) => a.at - b.at);
  for (const gap of goodGaps(
    good,
    bad.map((b) => b.at),
    GOOD,
    t.context,
    t.to,
  )) {
    const from = Date.parse(gap.from);
    const to = Date.parse(gap.to);
    if (to <= t.from) continue;
    const inside = bad.filter((b) => b.at > from && b.at < to);
    const journeys = new Map<string, number>();
    for (const b of inside) bump(journeys, b.what);
    r.outages.push({
      from,
      to,
      recovered: good.includes(to),
      known: good.includes(from),
      firstFailure: inside[0]?.at ?? from,
      failed: inside.length,
      journeys: ranked(journeys),
    });
  }
  return r;
}

export interface TimelineItem {
  at: number;
  text: string;
}

export interface Finding {
  finding: string;
  /** The command that shows the events behind it. */
  see?: string;
}

export interface Facts {
  from: number;
  to: number;
  /** Where the time before the window starts. */
  context: number;
  logins: Logins;
  changes: readonly ConfigChange[];
  restarts: readonly Restart[];
  patterns: readonly Pattern[];
  /** IDM's 5xx answers, by request, in the window and before it. */
  failures: { window: Map<string, number>; before: number };
  /** Whose error messages were read only up to some time in the window. */
  partly: ReadonlyArray<{ who: string; upTo: number }>;
}

/** How the finder names a command for some part of the incident; undefined with --in. */
export type See = (
  command: "stats" | "changes" | "patterns" | "errors",
  from: number,
  to: number,
) => string | undefined;

export function findings(f: Facts, see: See): Finding[] {
  const out: Finding[] = [];
  const add = (finding: string, command?: string) =>
    out.push({ finding, ...(command ? { see: command } : {}) });
  const real = f.changes.filter((c) => !isUnchanged(c));
  const last = (before: number) => real.findLast((c) => Date.parse(c.at) <= before);
  const { logins } = f;

  const total = [...logins.window.values()].reduce((a, b) => a + b, 0);
  const ok = logins.window.get(GOOD) ?? 0;
  if (logins.outages.length === 0) {
    add(
      total === 0
        ? "No journey was completed in the window, with success or without."
        : `No stretch without a successful login: ${ok} of ${total} journeys succeeded.`,
      total ? see("stats", f.from, f.to) : undefined,
    );
  }
  for (const o of logins.outages.slice(0, 5)) {
    const start = o.known ? `after ${clock(o.from)}` : `since before ${clock(o.from)}`;
    const end = o.recovered ? `until ${clock(o.to)}` : "to the end of the window";
    const [most] = o.journeys;
    add(
      `No successful login ${start} ${end} (${durationText(o.to - o.from)}): ${o.failed} failed${most ? `, ${most[1]} of them ${most[0]}` : ""}; the first at ${clock(o.firstFailure)}.`,
      see("stats", o.from - 30 * MINUTE_MS, o.to + 30 * MINUTE_MS),
    );
    const before = last(o.firstFailure);
    add(
      before
        ? `The last change before the first failure was ${ago(o.firstFailure - Date.parse(before.at))} earlier, at ${clock(Date.parse(before.at))}: ${changeLine(before)}.`
        : `No config, ESV or restart change is recorded between ${clock(f.context)} and the first failure.`,
      see("changes", f.context, o.firstFailure),
    );
    const near = f.patterns.filter(
      (p) =>
        p.baseline === 0 &&
        Date.parse(p.first) >= o.from - 5 * MINUTE_MS &&
        Date.parse(p.first) <= o.firstFailure + 10 * MINUTE_MS,
    );
    if (near.length) {
      add(
        `${count(near.length, "error pattern")} first seen around then: ${near.slice(0, 3).map(patternText).join("; ")}.`,
        see("patterns", o.from - 5 * MINUTE_MS, o.firstFailure + 10 * MINUTE_MS),
      );
    }
    if (o.recovered) {
      const fix = real.findLast((c) => {
        const t = Date.parse(c.at);
        return t > o.firstFailure && t <= o.to;
      });
      if (fix) {
        add(
          `The last change before logins worked again was ${ago(o.to - Date.parse(fix.at))} earlier, at ${clock(Date.parse(fix.at))}: ${changeLine(fix)}.`,
          see("changes", o.firstFailure, o.to),
        );
      }
    }
  }
  if (logins.outages.length > 5) {
    add(`${logins.outages.length - 5} more stretches without a successful login; see the report.`);
  }

  const within = real.filter((c) => Date.parse(c.at) >= f.from).length;
  if (logins.outages.length === 0 && real.length) {
    add(
      `${count(real.length, "change")}: ${within} in the window, ${real.length - within} in the ${durationText(f.from - f.context)} before it.`,
      see("changes", f.context, f.to),
    );
  }
  for (const r of f.restarts.slice(-3)) {
    const up = (what: string, list: readonly string[]) =>
      list.length
        ? `${what} ${list.map((x) => (x.startsWith("+") ? x : clock(Date.parse(x)))).join(", ")}`
        : "";
    const ups = [up("IDM up", r.idm_ready), up("AM up", r.am_started)].filter(Boolean).join("; ");
    add(
      r.asked
        ? `Restart asked for at ${clock(Date.parse(r.asked))} by ${r.by}: ${ups || "no start was logged after it"}.`
        : `Instances started without a request in the logs: ${ups}.`,
    );
  }
  const fresh = f.patterns.filter((p) => p.baseline === 0);
  for (const p of f.partly) {
    add(
      `${p.who} logged too many errors to read them all: only those up to ${clock(p.upTo)} are counted here (--max-events reads more).`,
    );
  }
  if (f.patterns.length) {
    const top = f.patterns[0] as Pattern;
    add(
      `${count(f.patterns.length, "error pattern")} in the window, ${fresh.length} not seen in the ${durationText(f.from - f.context)} before; the most frequent, ${top.count}×: ${patternText(top)}.`,
      see("errors", f.from, f.to),
    );
  } else add("No error messages from AM or IDM in the window.");
  const five = [...f.failures.window.values()].reduce((a, b) => a + b, 0);
  if (five) {
    const [most] = ranked(f.failures.window);
    add(
      `IDM answered ${count(five, "request")} with a 5xx (${f.failures.before} in the time before), most often ${(most as [string, number])[0]}.`,
    );
  }
  return out;
}

/** Everything with a time, in order: changes, restarts, when logins stopped and worked again. */
export function timelineOf(f: Facts): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (const c of f.changes) {
    if (isUnchanged(c) || c.type === "restart") continue;
    items.push({ at: Date.parse(c.at), text: `change: ${changeLine(c)}` });
  }
  for (const r of f.restarts) {
    const asked = r.asked === undefined ? undefined : Date.parse(r.asked);
    if (asked !== undefined) items.push({ at: asked, text: `restart asked for by ${r.by}` });
    for (const [name, list] of [
      ["IDM", r.idm_ready],
      ["AM", r.am_started],
    ] as const) {
      for (const x of list) {
        const m = /^\+(\d+)m$/.exec(x);
        const at = m && asked !== undefined ? asked + Number(m[1]) * MINUTE_MS : Date.parse(x);
        items.push({ at, text: `an ${name} instance is up` });
      }
    }
  }
  for (const o of f.logins.outages) {
    if (o.known) items.push({ at: o.from, text: "last successful login" });
    items.push({ at: o.firstFailure, text: "first failed login after it" });
    if (o.recovered) items.push({ at: o.to, text: "logins work again" });
  }
  for (const p of f.patterns) {
    if (p.baseline === 0) {
      items.push({ at: Date.parse(p.first), text: `new error, ${p.count}×: ${patternText(p)}` });
    }
  }
  return items.filter((i) => !Number.isNaN(i.at)).sort((a, b) => a.at - b.at);
}

export function patternText(p: Pattern): string {
  const cause = causeOf(p);
  const words = templateOf(p);
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const who = p.logger ? `${p.logger.split(".").at(-1)}: ` : "";
  return `${p.source} ${who}${clip(words, 160)}${cause && !words.includes(cause) ? ` (cause: ${clip(cause, 120)})` : ""}`;
}

/** 12-16 11:14:38Z: an incident can cross midnight. */
export function clock(ms: number): string {
  return Number.isNaN(ms) ? "?" : `${new Date(ms).toISOString().slice(5, 19).replace("T", " ")}Z`;
}

const ago = (ms: number) => durationText(Math.max(1000, ms));
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
export function bump(m: Map<string, number>, k: string): void {
  m.set(k, (m.get(k) ?? 0) + 1);
}
export function ranked(m: ReadonlyMap<string, number>): Array<[string, number]> {
  return [...m].sort((a, b) => b[1] - a[1]);
}
