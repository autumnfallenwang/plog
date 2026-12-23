import { join } from "node:path";
import { describeHome, findProfile, openHome, readProfiles } from "../core/config";
import { needLogKey, platformOf } from "../core/credentials";
import { ExitCode, PlogError, UsageError } from "../core/exit";
import { checkQuery, combine, type Level, levelFilter } from "../core/filters";
import type { RequestStats } from "../core/http";
import { printJson } from "../core/io";
import { checkSources, type LogApiTarget } from "../core/logapi";
import { withMarks } from "../core/marks";
import { loadNoise } from "../core/noise";
import { clampToRetention, local, resolveWindow, splitWindow, utc } from "../core/time";
import type { RunContext } from "../help/spec";
import { type Fetched, fetchEvents, wholeNumber, windowWarnings } from "./fetch";
import { compact, EventFile, parseSources, resolvePath, word } from "./log-run";

/**
 * plog search: pctl's search (cli/log.py, services/conn/log_service.py, fetch_historical_logs)
 * with its traps fixed: a window is required and never overridden (pctl: --days 1 won over
 * --from/--to); every filter runs on the tenant (pctl: levels after download); events go to the
 * file page by page (pctl: all at the end, so a killed search kept nothing); there is no silent
 * 100-page stop (pctl: max-pages 100 per window, a warning on stderr, exit 0); errors other than
 * a 429 are retried, and a failure keeps what was written and says so.
 */

interface SearchOptions {
  source?: string;
  since?: string;
  from?: string;
  to?: string;
  query?: string;
  txid?: string;
  level?: Level;
  out?: string;
  maxEvents?: string;
  splitNoise?: boolean;
  strict?: boolean;
}

export async function runSearch(ctx: RunContext): Promise<ExitCode> {
  const { io, shared } = ctx;
  const verbose = shared.verbose;
  const o = ctx.opts as SearchOptions;
  const conn = ctx.args[0] as string;
  const sources = parseSources(o.source, "plog search", conn);
  const base = `plog search ${conn} -c ${sources.join(",")}`;
  const started = io.now();
  const window = resolveWindow(withMarks(io, o), started, base);
  const windowArgs = o.since !== undefined ? `--since ${o.since}` : `--from ${o.from} --to ${o.to}`;
  if (o.query !== undefined) {
    checkQuery(o.query, (fixed) => `${base} ${windowArgs} -q ${word(fixed)}`);
  }
  const level: Level = o.level ?? "all";
  const maxEvents =
    o.maxEvents === undefined
      ? undefined
      : wholeNumber(
          o.maxEvents,
          "--max-events",
          "events",
          `${base} ${windowArgs} --max-events 10000`,
        );
  if (o.out !== undefined && /\.jsonl?$/i.test(o.out)) {
    throw new UsageError({
      message: `-o ${o.out} looks like a file, but search writes a folder (events.jsonl goes in it).`,
      why: "pctl's -o was a file; plog's search -o is the folder for the run's files.",
      tries: [`${base} ${windowArgs} -o ${word(o.out.replace(/\.jsonl?$/i, ""))}`],
    });
  }

  const home = openHome(shared, io);
  if (verbose) io.err(`home: ${describeHome(home)}\n`);
  const profile = findProfile(readProfiles(home, io), conn, home, "plog search");
  const key = needLogKey(conn, profile, io, "plog search");
  const noise = loadNoise(home, o.splitNoise === true);
  const stats: RequestStats = { requests: 0, rateLimitWaits: 0 };
  const target: LogApiTarget = { conn, platform: platformOf(profile), key, verbose, stats };
  await checkSources(
    io,
    home,
    target,
    sources,
    (fixed) => `plog search ${conn} -c ${fixed} ${windowArgs}`,
  );

  const filter = combine(o.query, levelFilter(level));
  const { kept, skipped } = clampToRetention(window, started);
  const parts = kept ? splitWindow(kept) : [];
  const dir = resolvePath(io, o.out ?? `plog-out/${conn}-search-${compact(started)}`);
  const file = new EventFile(join(dir, "events.jsonl"), io);
  const noiseFile = o.splitNoise ? new EventFile(join(dir, "noise.jsonl"), io) : undefined;
  if (verbose) {
    io.err(
      `window: ${utc(window.from)} to ${utc(window.to)} (local ${local(window.from)} to ${local(window.to)})\n`,
    );
    io.err(
      `requests: ${parts.length} window${parts.length === 1 ? "" : "s"} of at most 24 h, oldest first\n`,
    );
    io.err(`filter: ${filter ?? "none"}${o.txid ? `; transaction ${o.txid}` : ""}\n`);
    io.err(`noise list: ${noise.from}\n`);
  }

  let got: Fetched;
  try {
    got = await fetchEvents(
      io,
      target,
      { sources, parts, filter, txid: o.txid, maxEvents, query: o.query },
      { file, noise: { list: noise, file: noiseFile } },
    );
  } finally {
    file.close();
    noiseFile?.close();
  }
  const { events, pages, first, last, reason, failure } = got;
  const warnings = windowWarnings({
    window,
    kept,
    skipped,
    started,
    sources,
    filter,
    query: o.query,
    fragments: got.fragments,
  });

  const truncated = reason !== undefined;
  printJson(io, {
    command: "search",
    conn,
    sources,
    window: { from: utc(kept?.from ?? window.from), to: utc(window.to) },
    filters: {
      query: filter ?? null,
      txid: o.txid ?? null,
      level,
      split_noise: o.splitNoise === true,
    },
    events,
    repeats_skipped: got.repeats,
    noise: noiseFile ? { events: got.noise, file: noiseFile.shown } : null,
    pages,
    requests: stats.requests,
    rate_limit_waits: stats.rateLimitWaits,
    seconds: Math.round((io.now().getTime() - started.getTime()) / 1000),
    truncated,
    ...(truncated ? { reason } : {}),
    covered: first ? { first, last } : null,
    warnings,
    file: file.shown,
  });
  if (failure) throw failure;
  if (truncated && o.strict) {
    throw new PlogError(ExitCode.Truncated, {
      message: `the result was truncated (${reason}).`,
      why: first
        ? `It covers ${first} to ${last}; results come oldest first, so the newest events are the ones missing.`
        : "Nothing was written before it stopped.",
      tries: last ? [`${base} --from ${last} --to ${utc(window.to)}`] : [],
    });
  }
  return ExitCode.Done;
}
