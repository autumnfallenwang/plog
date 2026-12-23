import { join } from "node:path";
import {
  describeHome,
  findProfile,
  type Home,
  openHome,
  readProfiles,
  type StoredProfile,
} from "../core/config";
import { needLogKey, platformOf } from "../core/credentials";
import { inSources, timeOf } from "../core/events";
import { ExitCode, PlogError, UsageError } from "../core/exit";
import { checkQuery, combine, type Level, levelFilter } from "../core/filters";
import type { RequestStats } from "../core/http";
import { compileFilter } from "../core/localfilter";
import { checkSources, type LogApiTarget, type LogEvent } from "../core/logapi";
import { withMarks } from "../core/marks";
import { savedEvents, savedFiles } from "../core/saved";
import { isFragment, Joiner, joinSplit } from "../core/split";
import {
  clampToRetention,
  local,
  resolveWindow,
  splitWindow,
  utc,
  type Window,
} from "../core/time";
import type { RunContext } from "../help/spec";
import {
  type Around,
  fetchAround,
  fetchEvents,
  fetchSpread,
  halvesAlone,
  type Warning,
  wholeNumber,
  windowWarnings,
} from "./fetch";
import { compact, EventFile, parseSources, resolvePath, shown, word } from "./log-run";

/**
 * What the analysis commands read (ADR 0023): a tenant's stored events, fetched as search does
 * into the run's folder, or with --in a file plog saved, without any request. The same options
 * work on both; on a file plog applies them itself, with the tenant's rules. The commands get
 * whole events: the two halves of a split one are joined on the way (ADR 0027), the file keeps them.
 */

/** The options every analysis command shares (log-options.ts, analysisOptions). */
export interface InputOptions {
  in?: string;
  source?: string;
  since?: string;
  from?: string;
  to?: string;
  query?: string;
  txid?: string;
  level?: Level;
  out?: string;
  maxEvents?: string;
}

export interface ReadQuery {
  /** Sources to read; on a saved file, undefined means whatever is in it. */
  sources?: readonly string[];
  window?: Window;
  /** The whole _queryFilter. */
  filter?: string;
  txid?: string;
  maxEvents?: number;
  /** On a tenant, instead of maxEvents: at most this many, spread over the window (ADR 0029). */
  spread?: number;
  /** On a tenant, instead of both: some spans whole, the rest a sample (ADR 0033). */
  around?: Around;
  /** The user's -q, and with --level the filter they asked for, for the warnings. */
  query?: string;
  own?: string;
  /** The run's file for these events: events.jsonl. */
  file: string;
}

export interface ReadResult {
  window: Window | null;
  /** Events read, a joined one counted once. */
  events: number;
  /** Large events put together from the two entries the tenant stored. */
  joined: number;
  /** Events the tenant repeated at the start of a page, left out (ADR 0033). */
  repeats: number;
  pages: number;
  covered: { first: string; last: string } | null;
  truncated: boolean;
  reason?: string;
  /** With `spread` or `around`: the window held more, and only a part of it was read. */
  sampled?: boolean;
  /** With `around`: the spans asked for whole held too much for that. */
  focusSampled?: boolean;
  warnings: Warning[];
  /** Where the raw events are. */
  file: string;
  failure?: PlogError;
}

export interface Input {
  /** The profile, or null with --in. */
  conn: string | null;
  /** The --in path as given, or null. */
  saved: string | null;
  started: Date;
  /** The run's folder. */
  dir: string;
  home: Home;
  /** Missing with --in. */
  profile?: StoredProfile;
  target?: LogApiTarget;
  stats: RequestStats;
  read(q: ReadQuery, onEvent: (e: LogEvent, line: string) => void): Promise<ReadResult>;
  /** `prod`, or `--in file`: how a follow-up command names the same input. */
  again: string;
}

/** Opens a command's input: a profile, or --in. Exactly one of them. */
export async function openInput(
  ctx: RunContext,
  conn: string | undefined,
  o: InputOptions,
  example: { tenant: string; saved: string },
): Promise<Input> {
  const { io, shared } = ctx;
  const command = ctx.spec.path.join(" ");
  if (conn === undefined && o.in === undefined) {
    throw new UsageError({
      message: `${command} needs a profile to read from, or --in with a saved file.`,
      tries: [example.tenant, example.saved],
    });
  }
  if (conn !== undefined && o.in !== undefined) {
    throw new UsageError({
      message: `give a profile (${conn}) or --in, not both.`,
      why: "--in reads events that are already saved and asks no tenant.",
      tries: [example.saved, example.tenant],
    });
  }
  const started = io.now();
  const home = openHome(shared, io);
  const stats: RequestStats = { requests: 0, rateLimitWaits: 0 };
  const dir = resolvePath(
    io,
    o.out ?? `plog-out/${conn ?? "saved"}-${command.replaceAll(" ", "-")}-${compact(started)}`,
  );
  if (o.in !== undefined)
    return savedInput(ctx, o.in, { started, dir, home, stats }, example.saved);

  const name = conn as string;
  if (shared.verbose) io.err(`home: ${describeHome(home)}\n`);
  const profile = findProfile(readProfiles(home, io), name, home, `plog ${command}`);
  const key = needLogKey(name, profile, io, `plog ${command}`);
  const target: LogApiTarget = {
    conn: name,
    platform: platformOf(profile),
    key,
    verbose: shared.verbose,
    stats,
  };
  let checked = "";
  return {
    conn: name,
    saved: null,
    started,
    dir,
    home,
    profile,
    target,
    stats,
    again: name,
    async read(q, onEvent) {
      const sources = q.sources ?? [];
      const window = q.window as Window;
      if (checked !== sources.join(",")) {
        await checkSources(
          io,
          home,
          target,
          sources,
          (fixed) => `plog ${command} ${name} -c ${fixed}`,
        );
        checked = sources.join(",");
      }
      const { kept, skipped } = clampToRetention(window, started);
      const parts = kept ? splitWindow(kept) : [];
      if (shared.verbose) {
        io.err(
          `window: ${utc(window.from)} to ${utc(window.to)} (local ${local(window.from)} to ${local(window.to)})\n`,
        );
        io.err(`sources: ${sources.join(",")}; filter: ${q.filter ?? "none"}\n`);
      }
      const file = new EventFile(join(dir, q.file), io);
      const joiner = new Joiner();
      let got: Awaited<ReturnType<typeof fetchEvents>>;
      try {
        const plan = { sources, parts, filter: q.filter, txid: q.txid, query: q.query };
        const sink = {
          file,
          onEvent: (event: LogEvent, line: string) => {
            for (const e of joiner.push({ event, line })) onEvent(e.event, e.line);
          },
        };
        got = q.around
          ? await fetchAround(io, target, plan, q.around, sink)
          : q.spread !== undefined
            ? await fetchSpread(io, target, { ...plan, maxEvents: q.spread }, sink)
            : await fetchEvents(io, target, { ...plan, maxEvents: q.maxEvents }, sink);
        for (const e of joiner.rest()) onEvent(e.event, e.line);
      } finally {
        file.close();
      }
      return {
        window: { from: kept?.from ?? window.from, to: window.to },
        events: got.events - joiner.joined,
        joined: joiner.joined,
        repeats: got.repeats,
        pages: got.pages,
        covered: got.first && got.last ? { first: got.first, last: got.last } : null,
        truncated: got.reason !== undefined,
        reason: got.reason,
        sampled: got.sampled,
        focusSampled: got.focusSampled,
        warnings: windowWarnings({
          window,
          kept,
          skipped,
          started,
          sources,
          filter: q.own,
          query: q.query,
          fragments: got.fragments - 2 * joiner.joined,
          alone: true,
        }),
        file: file.shown,
        failure: got.failure,
      };
    },
  };
}

function savedInput(
  ctx: RunContext,
  given: string,
  run: Pick<Input, "started" | "dir" | "home" | "stats">,
  example: string,
): Input {
  const { io } = ctx;
  const path = resolvePath(io, given);
  const files = savedFiles(path, given, example);
  return {
    ...run,
    conn: null,
    saved: given,
    again: `--in ${word(given)}`,
    async read(q, onEvent) {
      const keep = q.filter ? compileFilter(q.filter) : undefined;
      const stats = { bad: 0 };
      let events = 0;
      let fragments = 0;
      let first: string | undefined;
      let last: string | undefined;
      let reason: string | undefined;
      let joined = 0;
      const joiner = new Joiner();
      let whole = 0;
      for (const { event, line } of joinSplit(savedEvents(files, stats), joiner)) {
        // Joined just now: counted below only if the filters keep it.
        const both = joiner.joined > whole;
        whole = joiner.joined;
        if (q.sources && !inSources(event, q.sources)) continue;
        if (q.window) {
          const t = timeOf(event);
          if (!(t >= q.window.from.getTime() && t < q.window.to.getTime())) continue;
        }
        if (q.txid && !hasTxid(event, q.txid)) continue;
        if (keep && !keep(event)) continue;
        if (q.maxEvents !== undefined && events >= q.maxEvents) {
          reason = `stopped at --max-events ${q.maxEvents}`;
          break;
        }
        events++;
        if (both) joined++;
        if (isFragment(event)) fragments++;
        if (typeof event.timestamp === "string") {
          if (first === undefined || event.timestamp < first) first = event.timestamp;
          if (last === undefined || event.timestamp > last) last = event.timestamp;
        }
        onEvent(event, line);
      }
      const warnings: Warning[] = [];
      if (stats.bad > 0) {
        warnings.push({
          code: "unreadable_lines",
          message: `${stats.bad} line${stats.bad === 1 ? " isn't an event" : "s aren't events"} plog can read, and ${stats.bad === 1 ? "was" : "were"} skipped`,
          count: stats.bad,
        });
      }
      if (fragments > 0) warnings.push(halvesAlone(fragments));
      return {
        window: q.window ?? null,
        events,
        joined,
        repeats: 0,
        pages: 0,
        covered: first && last ? { first, last } : null,
        truncated: reason !== undefined,
        reason,
        warnings,
        file: shown(io, path),
      };
    },
  };
}

/** The tenant's transactionId parameter, on a file: the id, or one of its sub-transactions. */
export function hasTxid(e: LogEvent, txid: string): boolean {
  if (typeof e.payload === "string") return e.payload.includes(txid);
  return JSON.stringify(e.payload ?? null).includes(txid);
}

/** -c/-q/--level/window/--max-events checked and combined, for the commands that take them all. */
export interface Asked {
  sources?: string[];
  window?: Window;
  filter?: string;
  /** The part of the filter the user gave (not the preset's). */
  own?: string;
  level: Level;
  maxEvents?: number;
}

export function readOptions(
  ctx: RunContext,
  conn: string | undefined,
  o: InputOptions,
  given: { sources?: readonly string[]; query?: string } = {},
): Asked {
  const command = `plog ${ctx.spec.path.join(" ")}`;
  const who = conn ?? `--in ${word(o.in ?? "")}`;
  let sources: string[] | undefined;
  if (o.source !== undefined) sources = parseSources(o.source, command, who);
  else if (given.sources) sources = [...given.sources];
  else if (o.in === undefined) sources = parseSources(undefined, command, who);
  const base = `${command} ${who}${sources ? ` -c ${sources.join(",")}` : ""}`;
  const anyTime = o.since !== undefined || o.from !== undefined || o.to !== undefined;
  const window =
    o.in === undefined || anyTime
      ? resolveWindow(withMarks(ctx.io, o), ctx.io.now(), base)
      : undefined;
  const times = o.since !== undefined ? `--since ${o.since}` : `--from ${o.from} --to ${o.to}`;
  if (o.query !== undefined) checkQuery(o.query, (f) => `${base} ${times} -q ${word(f)}`);
  if (o.out !== undefined && /\.jsonl?$/i.test(o.out)) {
    throw new UsageError({
      message: `-o ${o.out} looks like a file, but it is the folder for the run's files.`,
      tries: [`${base} ${times} -o ${word(o.out.replace(/\.jsonl?$/i, ""))}`],
    });
  }
  const level: Level = o.level ?? "all";
  return {
    sources,
    window,
    level,
    filter: combine(combine(given.query, o.query), levelFilter(level)),
    own: combine(o.query, levelFilter(level)),
    maxEvents:
      o.maxEvents === undefined
        ? undefined
        : wholeNumber(o.maxEvents, "--max-events", "events", `${base} ${times} --max-events 10000`),
  };
}

/** The part of every analysis summary that says what was read. */
export function inputSummary(
  ctx: RunContext,
  input: Input,
  asked: Asked,
  o: InputOptions,
  r: ReadResult,
) {
  return {
    command: ctx.spec.path.join(" "),
    ...(input.conn !== null ? { conn: input.conn } : { in: input.saved }),
    sources: asked.sources ?? "all in the file",
    window: r.window ? { from: utc(r.window.from), to: utc(r.window.to) } : null,
    filters: { query: asked.filter ?? null, txid: o.txid ?? null, level: asked.level },
    events: r.events,
    ...(r.joined > 0 ? { joined: r.joined } : {}),
    ...(input.conn !== null
      ? {
          repeats_skipped: r.repeats,
          requests: input.stats.requests,
          rate_limit_waits: input.stats.rateLimitWaits,
        }
      : {}),
    truncated: r.truncated,
    ...(r.truncated ? { reason: r.reason } : {}),
    covered: r.covered,
    warnings: r.warnings,
  };
}

/** After the summary is printed: a failed read still exits 4, and --strict refuses a partial one. */
export function finish(r: ReadResult, strict: boolean | undefined): ExitCode {
  if (r.failure) throw r.failure;
  if (r.truncated && strict) {
    throw new PlogError(ExitCode.Truncated, {
      message: `the result was truncated (${r.reason}).`,
      why: r.covered
        ? `It covers ${r.covered.first} to ${r.covered.last}.`
        : "Nothing was read before it stopped.",
    });
  }
  return ExitCode.Done;
}

/**
 * Reads that don't depend on each other, side by side: joining their sources into one request
 * made the tenant about four times slower (live), and one after the other adds their times up.
 * The events come back in time order, the first read's first where the times are equal.
 */
export async function readTogether(
  input: Input,
  queries: readonly ReadQuery[],
): Promise<{ events: LogEvent[]; result: ReadResult; files: string[] }> {
  const lists: LogEvent[][] = queries.map(() => []);
  const reads = await Promise.all(
    queries.map((q, i) => input.read(q, (e) => void (lists[i] as LogEvent[]).push(e))),
  );
  return {
    events: lists.flat().sort((a, b) => timeOf(a) - timeOf(b)),
    result: merged(reads),
    files: [...new Set(reads.map((r) => r.file))],
  };
}

/** Two reads of one window as one result: the counts together, and the first reason to stop. */
function merged(reads: readonly ReadResult[]): ReadResult {
  const [first, ...more] = reads as [ReadResult, ...ReadResult[]];
  return more.reduce<ReadResult>((a, b) => {
    const ends = [a.covered, b.covered].filter((c) => c !== null);
    return {
      window: a.window,
      events: a.events + b.events,
      joined: a.joined + b.joined,
      repeats: a.repeats + b.repeats,
      pages: a.pages + b.pages,
      covered: ends.length
        ? {
            first: ends.map((c) => c.first).sort()[0] as string,
            last: ends
              .map((c) => c.last)
              .sort()
              .at(-1) as string,
          }
        : null,
      truncated: a.truncated || b.truncated,
      reason: a.reason ?? b.reason,
      warnings: [
        ...a.warnings,
        ...b.warnings.filter((w) => !a.warnings.some((x) => x.code === w.code)),
      ],
      file: a.file,
      failure: a.failure ?? b.failure,
    };
  }, first);
}
