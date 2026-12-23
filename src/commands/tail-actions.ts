import { describeHome, findProfile, openHome, readProfiles } from "../core/config";
import { needLogKey, platformOf } from "../core/credentials";
import { timeOf } from "../core/events";
import { ApiError, ExitCode, UsageError } from "../core/exit";
import { checkQuery, combine, type Level, levelFilter } from "../core/filters";
import type { RequestStats } from "../core/http";
import type { Io } from "../core/io";
import { printJson } from "../core/io";
import { announce, type LiveTail, running } from "../core/live";
import { checkSources, type LogApiTarget } from "../core/logapi";
import { maskEvent } from "../core/mask";
import { isNoise, loadNoise } from "../core/noise";
import { local, MINUTE_MS, parseDuration } from "../core/time";
import type { RunContext } from "../help/spec";
import { backfill } from "./backfill";
import { compact, EventFile, parseSources, resolvePath, shown, word } from "./log-run";
import { GIVE_UP_MS, POLL_MS, type Polled, pollTail } from "./polling";

/**
 * plog tail: the live loop (polling.ts) written to a file. pctl filtered levels after download;
 * plog polls all sources in one request, filters on the tenant, counts what it drops, and says
 * when events may be missing.
 */

interface TailOptions {
  source?: string;
  query?: string;
  level?: Level;
  out?: string;
  duration?: string;
  echo?: boolean;
  mask?: boolean;
  splitNoise?: boolean;
  backfill?: boolean;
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
  if (o.mask && !o.echo) {
    throw new UsageError({
      message: "--mask only changes what --echo prints.",
      why: "The file always keeps events as the tenant sent them; without --echo no event is printed.",
      tries: [`${base} --echo --mask`],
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

  const perSource: Record<string, number> = {};
  let total = 0;
  let noiseEvents = 0;
  /** What the first answer has from before the start: some of it, not all (live). */
  const early = { events: 0, from: Number.POSITIVE_INFINITY };
  let lastProgress = started.getTime();
  const others = running(home, io).filter((t) => t.conn === conn);
  const live = announce(home, io, {
    conn,
    command: "tail",
    sources,
    filter: filter ?? null,
    file: file.path,
  });
  if (others[0]) io.err(alsoReading(io, others[0]));

  let so: Polled;
  try {
    so = await pollTail(
      io,
      target,
      { sources, filter, duration, started },
      {
        events(batch, now, { duplicates }) {
          const lines: string[] = [];
          const noiseLines: string[] = [];
          for (const { event, line } of batch) {
            if (isNoise(event, noise)) {
              noiseLines.push(line);
              noiseEvents++;
              continue;
            }
            lines.push(line);
            total++;
            const at = timeOf(event);
            if (at < started.getTime()) {
              early.events++;
              early.from = Math.min(early.from, at);
            }
            const s = typeof event.source === "string" ? event.source : "(none)";
            perSource[s] = (perSource[s] ?? 0) + 1;
            if (o.echo) io.out(`${o.mask ? maskEvent(event) : line}\n`);
          }
          file.write(lines);
          noiseFile?.write(noiseLines);
          if (!o.echo && now.getTime() - lastProgress >= MINUTE_MS) {
            lastProgress = now.getTime();
            io.err(`${progress(now, perSource, duplicates)}\n`);
          }
        },
        tick() {
          live.renew();
          return false;
        },
      },
    );
  } finally {
    live.end();
    file.close();
    noiseFile?.close();
  }
  const seconds = Math.round((io.now().getTime() - started.getTime()) / 1000);
  const late =
    o.backfill && !so.failure
      ? await backfill(
          io,
          target,
          { sources, filter, from: started, to: io.now() },
          {
            written: [file.path, ...(noiseFile ? [noiseFile.path] : [])],
            late: file.path.replace(/(\.jsonl)?$/, ".late.jsonl"),
          },
        )
      : null;

  // stdout stays one kind of thing: the summary, or with --echo the event stream (then the
  // summary goes to stderr), so it can be parsed or piped as is.
  const summary = {
    command: "tail",
    conn,
    sources,
    filters: { query: filter ?? null, level, split_noise: o.splitNoise === true },
    events: perSource,
    total,
    before_start: early.events
      ? { events: early.events, from: new Date(early.from).toISOString(), complete: false }
      : null,
    duplicates: so.duplicates,
    noise: noiseFile ? { events: noiseEvents, file: noiseFile.shown } : null,
    errors: so.errors,
    gaps: so.gaps,
    backfill: late,
    polls: so.polls,
    requests: stats.requests,
    rate_limit_waits: stats.rateLimitWaits,
    seconds,
    stopped_by: so.stoppedBy,
    file: file.shown,
  };
  if (o.echo) io.err(`${JSON.stringify(summary, null, 2)}\n`);
  else printJson(io, summary);
  if (so.failure) {
    throw new ApiError({
      message: `gave up after ${Math.round(GIVE_UP_MS / MINUTE_MS)} minutes of failed polls: ${so.failure.message.replace(/\.$/, "")}.`,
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

/** The warning for a second live reader: the first one's file has the events already. */
export function alsoReading(io: Io, t: LiveTail): string {
  const file = word(shown(io, t.file));
  return `warning: plog ${t.command} already reads ${t.conn} (${t.sources.join(",")}${t.filter ? ", filtered" : ""}) into ${file}. Both share the 60 requests a minute; to read its events instead:\n  plog watch --in ${file}\n`;
}
