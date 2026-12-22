import { holdsText } from "../core/events";
import { ApiError, UsageError } from "../core/exit";
import { firstValue, onlyTextMatch, TEXT_SOURCES, usesFieldPath } from "../core/filters";
import type { Io } from "../core/io";
import { type LogApiTarget, type LogEvent, readLogs } from "../core/logapi";
import { isNoise, type Noise } from "../core/noise";
import { isFragment } from "../core/split";
import { LAG_MS, MINUTE_MS, utc, type Window } from "../core/time";
import type { EventFile } from "./log-run";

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
  noise: number;
  fragments: number;
  pages: number;
  /** Timestamps of the first and last event kept. */
  first?: string;
  last?: string;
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
  const r: Fetched = { events: 0, noise: 0, fragments: 0, pages: 0 };
  let lastProgress = io.now().getTime();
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
      if (target.verbose) {
        io.err(`  page ${r.pages}: ${page.events.length} events, ${r.events} written\n`);
      }
      if (r.reason) return r;
      const more = cookie !== null || i < plan.parts.length - 1;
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
    | "unreadable_lines";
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
      message: `events reach the API 1–3 minutes late, so ${utc(from)} to ${utc(f.window.to)} may be incomplete; expected on a --since search`,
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
