import { describeHome, findProfile, openHome, readProfiles } from "../core/config";
import { needLogKey, platformOf } from "../core/credentials";
import { ApiError, ExitCode, UsageError } from "../core/exit";
import { checkQuery, combine, type Level, levelFilter } from "../core/filters";
import type { RequestStats } from "../core/http";
import { printJson } from "../core/io";
import { checkSources, type LogApiTarget, readLogs } from "../core/logapi";
import { maskEvent } from "../core/mask";
import { isNoise, loadNoise } from "../core/noise";
import { local, MINUTE_MS, parseDuration, SECOND_MS, utc } from "../core/time";
import type { RunContext } from "../help/spec";
import { compact, EventFile, parseSources, resolvePath, word } from "./log-run";

/**
 * plog tail: pctl's tail loop (core/conn/paic_api.py, stream_logs: GET /monitoring/logs/tail with
 * the cookie, a poll every 5 s) with its traps fixed: it ended for good on its first error and
 * kept no record of what it dropped; the endpoint can re-send events, and pctl kept them twice;
 * levels were filtered after download. plog polls all sources in one request, filters on the
 * tenant, drops re-sent events and counts them, keeps going through errors, and says when
 * events may be missing.
 */

/** pctl's interval: 12 requests a minute of the shared 60. */
export const POLL_MS = 5 * SECOND_MS;
/** The most events one tail answer holds (Ping's docs); a poll that full may have missed some. */
export const TAIL_MAX = 15_000;
/** How long plog keeps trying through errors before it gives up (exit 4). */
export const GIVE_UP_MS = 5 * MINUTE_MS;
/** The wait between tries while polls fail (each poll already retries with backoff). */
const ERROR_WAIT_MS = 15 * SECOND_MS;
/** A stretch without a good poll longer than this is reported as a gap. */
const GAP_MS = MINUTE_MS;
/** Events remembered for de-duplication: several polls' worth on the busiest source seen. */
const REMEMBER = 50_000;

interface TailOptions {
  source?: string;
  query?: string;
  level?: Level;
  out?: string;
  duration?: string;
  echo?: boolean;
  mask?: boolean;
  splitNoise?: boolean;
}

interface Gap {
  from: string;
  to: string;
  why: string;
}

export async function runTail(ctx: RunContext): Promise<ExitCode> {
  const { io, shared } = ctx;
  const verbose = shared.verbose;
  const o = ctx.opts as TailOptions;
  const conn = ctx.args[0] as string;
  const sources = parseSources(o.source, "plog tail", conn);
  const base = `plog tail ${conn} -c ${sources.join(",")}`;
  const duration =
    o.duration === undefined
      ? undefined
      : parseDuration(o.duration, "--duration", `${base} --duration <dur>`);
  if (o.query !== undefined) checkQuery(o.query, (fixed) => `${base} -q ${word(fixed)}`);
  if (o.mask === false && !o.echo) {
    throw new UsageError({
      message: "--no-mask only changes what --echo prints.",
      why: "The file always keeps events as returned; without --echo nothing else is printed.",
      tries: [`${base} --echo --no-mask`],
    });
  }
  const level: Level = o.level ?? "all";

  const home = openHome(shared, io);
  if (verbose) io.err(`home: ${describeHome(home)}\n`);
  const profile = findProfile(readProfiles(home, io), conn, home, "plog tail");
  const key_ = needLogKey(conn, profile, io, "plog tail");
  const noise = loadNoise(home, o.splitNoise === true);
  const stats: RequestStats = { requests: 0, rateLimitWaits: 0 };
  const target: LogApiTarget = { conn, platform: platformOf(profile), key: key_, verbose, stats };
  await checkSources(io, home, target, sources, (fixed) => `plog tail ${conn} -c ${fixed}`);

  const filter = combine(o.query, levelFilter(level));
  const started = io.now();
  const file = new EventFile(
    resolvePath(io, o.out ?? `plog-out/${conn}-tail-${compact(started)}.jsonl`),
    io,
  );
  const noiseFile = o.splitNoise
    ? new EventFile(file.path.replace(/(\.jsonl)?$/, ".noise.jsonl"), io)
    : undefined;
  if (verbose) {
    io.err(`filter: ${filter ?? "none"}; noise list: ${noise.from}\n`);
    io.err(
      `polling every ${POLL_MS / 1000} s${duration ? ` for ${o.duration}` : " until Ctrl-C"}\n`,
    );
  }

  // Ctrl-C ends the run after one last poll; the summary is still printed.
  let stopping = false;
  let wake: (() => void) | undefined;
  const undo = io.onInterrupt(() => {
    stopping = true;
    wake?.();
  });
  const elapsed = () => io.now().getTime() - started.getTime();
  const nap = async (ms: number) => {
    const left = duration === undefined ? ms : Math.max(0, duration - elapsed());
    if (left === 0 || stopping) return;
    await Promise.race([io.sleep(Math.min(ms, left)), new Promise<void>((r) => (wake = r))]);
    wake = undefined;
  };

  const perSource: Record<string, number> = {};
  const seen = new Set<string>();
  const order: string[] = [];
  let total = 0;
  let duplicates = 0;
  let noiseEvents = 0;
  let errors = 0;
  let polls = 0;
  const gaps: Gap[] = [];
  let cookie: string | null = null;
  let lastGood = started;
  let failingSince: Date | undefined;
  let lastProgress = started.getTime();
  let stoppedBy: "duration" | "interrupt" | "errors" = "duration";
  let failure: ApiError | undefined;

  try {
    for (;;) {
      let page: Awaited<ReturnType<typeof readLogs>> | undefined;
      try {
        page = await readLogs(io, target, "tail", { sources, filter, cookie });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        errors++;
        failingSince ??= io.now();
        if (io.now().getTime() - failingSince.getTime() >= GIVE_UP_MS) {
          failure = e;
          stoppedBy = "errors";
          break;
        }
        io.err(`warning: ${e.message} plog keeps trying.\n`);
      }
      if (page) {
        const now = io.now();
        if (failingSince && now.getTime() - lastGood.getTime() > GAP_MS) {
          gaps.push({
            from: utc(lastGood),
            to: utc(now),
            why: "polls failed; events from this span may be missing",
          });
        }
        failingSince = undefined;
        lastGood = now;
        polls++;
        if (page.events.length >= TAIL_MAX) {
          gaps.push({
            from: utc(new Date(now.getTime() - POLL_MS)),
            to: utc(now),
            why: `a poll returned the tail's maximum (${TAIL_MAX.toLocaleString("en-US")} events), so some may be missing`,
          });
        }
        cookie = page.cookie ?? cookie;
        const lines: string[] = [];
        const noiseLines: string[] = [];
        for (const [n, event] of page.events.entries()) {
          // A re-sent event is the same text again (the endpoint sends it byte for byte).
          const line = page.lines[n] as string;
          const k = line;
          if (seen.has(k)) {
            duplicates++;
            continue;
          }
          seen.add(k);
          order.push(k);
          if (order.length > REMEMBER) seen.delete(order.shift() as string);
          if (isNoise(event, noise)) {
            noiseLines.push(line);
            noiseEvents++;
            continue;
          }
          lines.push(line);
          total++;
          const s = typeof event.source === "string" ? event.source : "(none)";
          perSource[s] = (perSource[s] ?? 0) + 1;
          if (o.echo) io.out(`${o.mask === false ? line : maskEvent(event)}\n`);
        }
        file.write(lines);
        noiseFile?.write(noiseLines);
        if (!o.echo && now.getTime() - lastProgress >= MINUTE_MS) {
          lastProgress = now.getTime();
          io.err(`${progress(now, perSource, duplicates)}\n`);
        }
      }
      if (stopping) {
        stoppedBy = "interrupt";
        break;
      }
      if (duration !== undefined && elapsed() >= duration) break;
      await nap(page ? POLL_MS : ERROR_WAIT_MS);
    }
  } finally {
    undo();
    file.close();
    noiseFile?.close();
  }

  // stdout stays one kind of thing: the summary, or with --echo the event stream (then the
  // summary goes to stderr), so it can be parsed or piped as is.
  const summary = {
    command: "tail",
    conn,
    sources,
    filters: { query: filter ?? null, level, split_noise: o.splitNoise === true },
    events: perSource,
    total,
    duplicates,
    noise: noiseFile ? { events: noiseEvents, file: noiseFile.shown } : null,
    errors,
    gaps,
    polls,
    requests: stats.requests,
    rate_limit_waits: stats.rateLimitWaits,
    seconds: Math.round(elapsed() / 1000),
    stopped_by: stoppedBy,
    file: file.shown,
  };
  if (o.echo) io.err(`${JSON.stringify(summary, null, 2)}\n`);
  else printJson(io, summary);
  if (failure) {
    throw new ApiError({
      message: `gave up after ${Math.round(GIVE_UP_MS / MINUTE_MS)} minutes of failed polls: ${failure.message.replace(/\.$/, "")}.`,
      why: "The events before that are in the file. The tenant or the network may be down, or other readers are using up the rate limit.",
      tries: [`${base} -o ${word(file.shown.replace(/\.jsonl$/, "-2.jsonl"))}`],
    });
  }
  return ExitCode.Done;
}

/** "12:01 am-core 1,204 | idm-core 23,580 | dup 312": local time, events per source so far. */
function progress(now: Date, perSource: Record<string, number>, duplicates: number): string {
  const counts = Object.entries(perSource)
    .sort((a, b) => b[1] - a[1])
    .map(([s, n]) => `${s} ${n.toLocaleString("en-US")}`);
  const time = local(now).slice(11, 16);
  const parts = [
    ...(counts.length ? counts : ["no events yet"]),
    `dup ${duplicates.toLocaleString("en-US")}`,
  ];
  return `${time} ${parts.join(" | ")}`;
}
