import { holdsText } from "../core/events";
import { ApiError, UsageError } from "../core/exit";
import { firstValue, onlyTextMatch, TEXT_SOURCES, usesFieldPath } from "../core/filters";
import type { Io } from "../core/io";
import { type LogApiTarget, type LogEvent, PAGE_SIZE, readLogs } from "../core/logapi";
import { isNoise, type Noise } from "../core/noise";
import { isFragment } from "../core/split";
import { DAY_MS, LAG_MS, LATE, MINUTE_MS, splitWindow, utc, type Window } from "../core/time";
import type { EventFile } from "./log-run";

/** What a look back to compare with reads at most (ADR 0025, ADR 0029). */
export const BASELINE_EVENTS = 20_000;

/**
 * Reading stored events from the tenant, page by page, oldest first: what search does, shared by
 * every command that reads a window (stats, patterns, trace, changes, incident). The file gets
 * each event exactly as sent; `onEvent` sees it for the analysis.
 */

export interface FetchPlan {
  sources: readonly string[];
  /** Windows of at most 24 hours, oldest first. */
  parts: readonly Window[];
  filter?: string;
  txid?: string;
  maxEvents?: number;
  /** Asked after each page while there is more: true stops there, and `leftAt` says where. */
  leave?: (so: Fetched, at: Date) => boolean;
  /** The user's own -q, if any: a 500 on the first page is most often a filter problem. */
  query?: string;
}

export interface FetchSink {
  file?: EventFile;
  noise?: { list: Noise; file?: EventFile };
  onEvent?: (event: LogEvent, line: string) => void;
}

export interface Fetched {
  events: number;
  /** Events the tenant sent again at the start of a page, left out (ADR 0033). */
  repeats: number;
  noise: number;
  fragments: number;
  pages: number;
  /** Timestamps of the first and last event kept. */
  first?: string;
  last?: string;
  /** Where `leave` stopped it: everything before was read. */
  leftAt?: Date;
  /** Only a part was read, spread over the time (fetchSpread, fetchAround). */
  sampled?: boolean;
  /** fetchAround: not even the spans asked for in full were read whole. */
  focusSampled?: boolean;
  /** Why it stopped early; missing when it read everything. */
  reason?: string;
  /** The API error behind `reason`, to be thrown once the summary is printed. */
  failure?: ApiError;
}

export async function fetchEvents(
  io: Io,
  target: LogApiTarget,
  plan: FetchPlan,
  sink: FetchSink,
): Promise<Fetched> {
  const r: Fetched = nothing();
  let lastProgress = io.now().getTime();
  /** The last event of the page before: the tenant starts the next page with it (ADR 0033). */
  let edge: string | undefined;
  for (const [i, part] of plan.parts.entries()) {
    let cookie: string | null = null;
    do {
      let page: Awaited<ReturnType<typeof readLogs>>;
      try {
        page = await readLogs(io, target, "logs", {
          sources: plan.sources,
          from: part.from,
          to: part.to,
          filter: plan.filter,
          txid: plan.txid,
          cookie,
        });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        r.failure = r.pages === 0 && plan.query !== undefined ? filterHint(e) : e;
        r.reason = `the tenant kept failing: ${e.message.replace(/\.$/, "")}`;
        return r;
      }
      r.pages++;
      const lines: string[] = [];
      const noiseLines: string[] = [];
      for (const [n, event] of page.events.entries()) {
        const line = page.lines[n] as string;
        if (n === 0 && line === edge) {
          r.repeats++;
          continue;
        }
        if (sink.noise && isNoise(event, sink.noise.list)) {
          noiseLines.push(line);
          r.noise++;
          continue;
        }
        if (plan.maxEvents !== undefined && r.events >= plan.maxEvents) {
          r.reason = `stopped at --max-events ${plan.maxEvents}`;
          break;
        }
        if (isFragment(event)) r.fragments++;
        lines.push(line);
        r.events++;
        if (typeof event.timestamp === "string") {
          r.first ??= event.timestamp;
          r.last = event.timestamp;
        }
        sink.onEvent?.(event, line);
      }
      sink.file?.write(lines);
      sink.noise?.file?.write(noiseLines);
      cookie = page.cookie;
      edge = page.lines.at(-1) ?? edge;
      if (target.verbose) {
        io.err(`  page ${r.pages}: ${page.events.length} events, ${r.events} written\n`);
      }
      if (r.reason) return r;
      const more = cookie !== null || i < plan.parts.length - 1;
      if (more && plan.leave) {
        // The API takes milliseconds: what else the last one held is passed over.
        const at = cookie !== null && r.last ? new Date(Date.parse(r.last) + 1) : part.to;
        if (plan.leave(r, at)) {
          r.leftAt = at;
          return r;
        }
      }
      if (plan.maxEvents !== undefined && r.events >= plan.maxEvents && more) {
        r.reason = `stopped at --max-events ${plan.maxEvents}`;
        return r;
      }
      const now = io.now().getTime();
      if (more && now - lastProgress >= MINUTE_MS) {
        lastProgress = now;
        const end = (plan.parts.at(-1) as Window).to;
        io.err(
          `reached ${utc(new Date(r.last ?? part.to)).replace(/\.\d+Z$/, "Z")} of ${utc(end)}: ${r.events.toLocaleString("en-US")} events, ${r.pages} pages\n`,
        );
      }
    } while (cookie);
  }
  return r;
}

const nothing = (): Fetched => ({ events: 0, repeats: 0, noise: 0, fragments: 0, pages: 0 });

/** Counts a later read of the same run in. */
function add(r: Fetched, s: Fetched): void {
  r.events += s.events;
  r.repeats += s.repeats;
  r.noise += s.noise;
  r.fragments += s.fragments;
  r.pages += s.pages;
  r.first ??= s.first;
  r.last = s.last ?? r.last;
}

/**
 * At most `maxEvents` events that stand for the whole time (ADR 0029): all of them when they fit.
 * Once the pace so far says they won't, the time left is cut into equal parts, one for each page
 * still allowed, and the first page of each is read.
 */
export async function fetchSpread(
  io: Io,
  target: LogApiTarget,
  plan: FetchPlan & { maxEvents: number },
  sink: FetchSink,
): Promise<Fetched> {
  const most = plan.maxEvents;
  const start = plan.parts[0]?.from.getTime() ?? 0;
  const end = plan.parts.at(-1)?.to.getTime() ?? 0;
  const leave = (so: Fetched, at: Date) =>
    so.events * (end - at.getTime()) > (most - so.events) * (at.getTime() - start);
  const r = await fetchEvents(io, target, { ...plan, leave }, sink);
  if (r.leftAt === undefined || r.failure) return r;

  const at = r.leftAt.getTime();
  const parts = Math.ceil((most - r.events) / PAGE_SIZE);
  if (parts > 0) {
    io.err(
      `too many events from ${utc(new Date(start))} to ${utc(new Date(end))} to read them all: taking up to ${PAGE_SIZE.toLocaleString("en-US")} from each of ${parts} parts of the time left\n`,
    );
  }
  const edge = (i: number) => (i === parts ? end : Math.floor(at + (i * (end - at)) / parts));
  r.sampled = parts === 0;
  for (let i = 0; i < parts; i++) {
    const from = edge(i);
    const to = Math.min(edge(i + 1), from + DAY_MS);
    if (to <= from) continue;
    const s = await fetchEvents(
      io,
      target,
      {
        ...plan,
        query: undefined,
        parts: [{ from: new Date(from), to: new Date(to) }],
        maxEvents: Math.min(PAGE_SIZE, most - r.events),
      },
      sink,
    );
    add(r, s);
    if (s.failure) return { ...r, sampled: true, reason: s.reason, failure: s.failure };
    if (s.reason !== undefined || to < edge(i + 1)) r.sampled = true;
  }
  return r;
}

/** Which part of a window matters most, and how many events to read at most (ADR 0033). */
export interface Around {
  /** Read whole, up to `whole` events together. */
  focus: readonly Window[];
  whole: number;
  /** The rest of the window: at most this many, spread over it. */
  rest: number;
}

/** A window with some spans of it read whole and the rest as a sample, oldest first. */
export async function fetchAround(
  io: Io,
  target: LogApiTarget,
  plan: FetchPlan,
  around: Around,
  sink: FetchSink,
): Promise<Fetched> {
  const [first, last] = [plan.parts[0], plan.parts.at(-1)];
  const r = nothing();
  if (!first || !last) return r;
  const pieces = cut({ from: first.from, to: last.to }, around.focus);
  const length = (w: Window) => w.to.getTime() - w.from.getTime();
  const all = (focus: boolean) =>
    pieces.filter((p) => p.focus === focus).reduce((n, p) => n + length(p), 0);
  const [inFocus, outside] = [all(true), all(false)];
  for (const p of pieces) {
    const share = p.focus
      ? (around.whole * length(p)) / inFocus
      : (around.rest * length(p)) / outside;
    // One page would only show the start of a short piece.
    const least = Math.min(3 * PAGE_SIZE, p.focus ? around.whole : around.rest);
    const s = await fetchSpread(
      io,
      target,
      { ...plan, parts: splitWindow(p), maxEvents: Math.max(least, Math.round(share)) },
      sink,
    );
    add(r, s);
    if (s.sampled || (s.reason !== undefined && !s.failure)) {
      if (p.focus) r.focusSampled = true;
      else r.sampled = true;
    }
    if (s.failure) return { ...r, reason: s.reason, failure: s.failure };
  }
  return r;
}

/** A window in pieces, oldest first: the spans of `focus` that are in it, and what is between. */
function cut(w: Window, focus: readonly Window[]): Array<Window & { focus: boolean }> {
  const out: Array<Window & { focus: boolean }> = [];
  let at = w.from.getTime();
  const end = w.to.getTime();
  const add = (to: number, inFocus: boolean) => {
    if (to > at) out.push({ from: new Date(at), to: new Date(to), focus: inFocus });
    at = Math.max(at, to);
  };
  for (const f of [...focus].sort((a, b) => a.from.getTime() - b.from.getTime())) {
    add(Math.min(f.from.getTime(), end), false);
    add(Math.min(f.to.getTime(), end), true);
  }
  add(end, false);
  return out;
}

/** A 500 on the first page of a search with -q is most often a filter the tenant can't parse. */
function filterHint(e: ApiError): ApiError {
  if (!/HTTP 500/.test(e.message)) return e;
  return new ApiError({
    message: e.message,
    why: "An HTTP 500 on a search's first request usually means the tenant couldn't parse the -q filter (a quote or a parenthesis out of place, or an operator it lacks).",
    tries: ["plog help filters"],
  });
}

// ---- warnings, the same for every command that reads a window ----------------------------------

export interface Warning {
  code:
    | "retention"
    | "recent_window"
    | "field_filter_split"
    | "split_entries"
    | "text_filter_json"
    | "unreadable_lines"
    | "baseline_sampled";
  message: string;
  [detail: string]: unknown;
}

export interface WarningFacts {
  window: Window;
  kept?: Window;
  skipped?: Window;
  started: Date;
  sources: readonly string[];
  filter?: string;
  query?: string;
  /** Halves of split entries; `alone` when the others were joined (ADR 0027). */
  fragments: number;
  alone?: boolean;
}

export function windowWarnings(f: WarningFacts): Warning[] {
  const warnings: Warning[] = [];
  if (f.skipped) {
    warnings.push({
      code: "retention",
      message: `${f.kept ? "part of the window is" : "the window is"} older than the 30 days the tenant keeps logs, and was skipped`,
      skipped: { from: utc(f.skipped.from), to: utc(f.skipped.to) },
    });
  }
  const fresh = f.started.getTime() - LAG_MS;
  if (f.window.to.getTime() > fresh) {
    const from = new Date(Math.max(f.window.from.getTime(), fresh));
    warnings.push({
      code: "recent_window",
      message: `events reach the API late (${LATE}), so ${utc(from)} to ${utc(f.window.to)} may be incomplete; expected on a --since search`,
      span: { from: utc(from), to: utc(f.window.to) },
    });
  }
  if (f.filter && usesFieldPath(f.filter) && f.sources.some((s) => !TEXT_SOURCES.has(s))) {
    const value = f.query && usesFieldPath(f.query) ? firstValue(f.query) : undefined;
    warnings.push({
      code: "field_filter_split",
      message:
        "the filter matches JSON fields, which miss events the tenant stored as two text entries because they were too large; plog can't see or count those",
      ...(value ? { catch_both: `(${f.query}) or /payload co "${value}"` } : {}),
    });
  }
  if (f.query && onlyTextMatch(f.query) && !f.sources.some(holdsText)) {
    warnings.push({
      code: "text_filter_json",
      message: `/payload co, sw and eq match text payloads only, and ${f.sources.join(", ")} holds JSON events, so this filter can match nothing but fragments of split entries; name a field instead, such as /payload/message co "…"`,
    });
  }
  if (f.fragments > 0) warnings.push(f.alone ? halvesAlone(f.fragments) : halves(f.fragments));
  return warnings;
}

/** search keeps the entries as they came, so it only counts them. */
function halves(count: number): Warning {
  return {
    code: "split_entries",
    message: `${count} event${count === 1 ? " is a fragment" : "s are fragments"} of large entries the tenant split in two (text from a JSON source); the file keeps them as returned`,
    count,
  };
}

/** Halves the analysis couldn't join: what such an event says is in no finding. */
export function halvesAlone(count: number): Warning {
  return {
    code: "split_entries",
    message: `${count} event${count === 1 ? " is half" : "s are halves"} of large entries the tenant split in two, without the other half in what was read; plog can't tell what ${count === 1 ? "it says" : "they say"}, so a large event may be missing from the result`,
    count,
  };
}

/** --max-events and --top: a whole number of at least 1. */
export function wholeNumber(text: string, option: string, what: string, example: string): number {
  const n = Number(text);
  if (!/^\d+$/.test(text.trim()) || !Number.isSafeInteger(n) || n < 1) {
    throw new UsageError({
      message: `${option} ${text} isn't a whole number of ${what}.`,
      tries: [example],
    });
  }
  return n;
}
