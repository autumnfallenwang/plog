import { join } from "node:path";
import { describeHome, findProfile, openHome, readProfiles } from "../core/config";
import { needLogKey, platformOf } from "../core/credentials";
import { ApiError, ExitCode, PlogError, UsageError } from "../core/exit";
import {
  checkQuery,
  combine,
  firstValue,
  type Level,
  levelFilter,
  onlyTextMatch,
  TEXT_SOURCES,
  usesFieldPath,
} from "../core/filters";
import type { RequestStats } from "../core/http";
import { printJson } from "../core/io";
import { checkSources, type LogApiTarget, readLogs } from "../core/logapi";
import { isNoise, loadNoise } from "../core/noise";
import { clampToRetention, LAG_MS, local, resolveWindow, splitWindow, utc } from "../core/time";
import type { RunContext } from "../help/spec";
import { compact, EventFile, isFragment, parseSources, resolvePath, word } from "./log-run";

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

interface Warning {
  code: "retention" | "recent_window" | "field_filter_split" | "split_entries" | "text_filter_json";
  message: string;
  [detail: string]: unknown;
}

export async function runSearch(ctx: RunContext): Promise<ExitCode> {
  const { io, shared } = ctx;
  const verbose = shared.verbose;
  const o = ctx.opts as SearchOptions;
  const conn = ctx.args[0] as string;
  const sources = parseSources(o.source, "plog search", conn);
  const base = `plog search ${conn} -c ${sources.join(",")}`;
  const started = io.now();
  const window = resolveWindow({ since: o.since, from: o.from, to: o.to }, started, base);
  const windowArgs = o.since !== undefined ? `--since ${o.since}` : `--from ${o.from} --to ${o.to}`;
  if (o.query !== undefined) {
    checkQuery(o.query, (fixed) => `${base} ${windowArgs} -q ${word(fixed)}`);
  }
  const level: Level = o.level ?? "all";
  const maxEvents = o.maxEvents === undefined ? undefined : positive(o.maxEvents, base, windowArgs);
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

  let events = 0;
  let pages = 0;
  let noiseEvents = 0;
  let fragments = 0;
  let first: string | undefined;
  let last: string | undefined;
  let reason: string | undefined;
  let failure: PlogError | undefined;
  try {
    outer: for (const [i, part] of parts.entries()) {
      let cookie: string | null = null;
      do {
        let page: Awaited<ReturnType<typeof readLogs>>;
        try {
          page = await readLogs(io, target, "logs", {
            sources,
            from: part.from,
            to: part.to,
            filter,
            txid: o.txid,
            cookie,
          });
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          failure = pages === 0 && o.query !== undefined ? filterHint(e) : e;
          reason = `the tenant kept failing: ${e.message.replace(/\.$/, "")}`;
          break outer;
        }
        pages++;
        const lines: string[] = [];
        const noiseLines: string[] = [];
        for (const [n, event] of page.events.entries()) {
          if (isNoise(event, noise)) {
            noiseLines.push(page.lines[n] as string);
            noiseEvents++;
            continue;
          }
          if (maxEvents !== undefined && events >= maxEvents) {
            reason = `stopped at --max-events ${maxEvents}`;
            break;
          }
          if (isFragment(event)) fragments++;
          lines.push(page.lines[n] as string);
          events++;
          if (typeof event.timestamp === "string") {
            first ??= event.timestamp;
            last = event.timestamp;
          }
        }
        file.write(lines);
        noiseFile?.write(noiseLines);
        cookie = page.cookie;
        if (verbose) io.err(`  page ${pages}: ${page.events.length} events, ${events} written\n`);
        if (reason) break outer;
        const more = cookie !== null || i < parts.length - 1;
        if (maxEvents !== undefined && events >= maxEvents && more) {
          reason = `stopped at --max-events ${maxEvents}`;
          break outer;
        }
      } while (cookie);
    }
  } finally {
    file.close();
    noiseFile?.close();
  }

  const warnings: Warning[] = [];
  if (skipped) {
    warnings.push({
      code: "retention",
      message: `${kept ? "part of the window is" : "the window is"} older than the 30 days the tenant keeps logs, and was skipped`,
      skipped: { from: utc(skipped.from), to: utc(skipped.to) },
    });
  }
  const fresh = started.getTime() - LAG_MS;
  if (window.to.getTime() > fresh) {
    const from = new Date(Math.max(window.from.getTime(), fresh));
    warnings.push({
      code: "recent_window",
      message: `events reach the API 1–3 minutes late, so ${utc(from)} to ${utc(window.to)} may be incomplete; expected on a --since search`,
      span: { from: utc(from), to: utc(window.to) },
    });
  }
  if (filter && usesFieldPath(filter) && sources.some((s) => !TEXT_SOURCES.has(s))) {
    const value = o.query && usesFieldPath(o.query) ? firstValue(o.query) : undefined;
    warnings.push({
      code: "field_filter_split",
      message:
        "the filter matches JSON fields, which miss events the tenant stored as two text entries because they were too large; plog can't see or count those",
      ...(value ? { catch_both: `(${o.query}) or /payload co "${value}"` } : {}),
    });
  }
  const holdsText = sources.some((s) => TEXT_SOURCES.has(s) || s === "idm-everything");
  if (o.query && onlyTextMatch(o.query) && !holdsText) {
    warnings.push({
      code: "text_filter_json",
      message: `/payload co, sw and eq match text payloads only, and ${sources.join(", ")} holds JSON events, so this filter can match nothing but fragments of split entries; name a field instead, such as /payload/message co "…"`,
    });
  }
  if (fragments > 0) {
    warnings.push({
      code: "split_entries",
      message: `${fragments} event${fragments === 1 ? " is a fragment" : "s are fragments"} of large entries the tenant split in two (text from a JSON source); the file keeps them as returned`,
      count: fragments,
    });
  }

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
    noise: noiseFile ? { events: noiseEvents, file: noiseFile.shown } : null,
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

function positive(text: string, base: string, windowArgs: string): number {
  const n = Number(text);
  if (!/^\d+$/.test(text.trim()) || !Number.isSafeInteger(n) || n < 1) {
    throw new UsageError({
      message: `--max-events ${text} isn't a whole number of events.`,
      tries: [`${base} ${windowArgs} --max-events 10000`],
    });
  }
  return n;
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
