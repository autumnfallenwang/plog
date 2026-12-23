import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { inSources, timeOf } from "../core/events";
import { ApiError, ExitCode, PlogError, UsageError } from "../core/exit";
import { checkQuery, combine, type Level, levelFilter } from "../core/filters";
import { announce, running } from "../core/live";
import { compileFilter } from "../core/localfilter";
import { checkSources, type LogEvent } from "../core/logapi";
import { printer } from "../core/mask";
import { Follower, savedEvents, savedFiles } from "../core/saved";
import { Joiner, joinSplit } from "../core/split";
import { durationText } from "../core/stats";
import { MINUTE_MS, parseDuration, utc } from "../core/time";
import { type Condition, parseUntil, sourcesOf } from "../core/until";
import {
  conditionFilter,
  countsOf,
  NewLimit,
  time,
  WATCH_SOURCES,
  Watcher,
  type WatchLine,
  watchFilter,
} from "../core/watch";
import type { RunContext } from "../help/spec";
import { type Backfilled, backfill } from "./backfill";
import { BASELINE_EVENTS } from "./fetch";
import { type Input, openInput } from "./input";
import { EventFile, parseSources, resolvePath, shown, word, writeJsonFile } from "./log-run";
import { GIVE_UP_MS, napper, POLL_MS, type Polled, pollTail } from "./polling";
import { short } from "./stats-actions";
import { alsoReading } from "./tail-actions";

/** plog watch: a live tail, or a saved file, told in one line per thing that happens (ADR 0025). */

interface WatchOptions {
  in?: string;
  source?: string;
  query?: string;
  level?: Level;
  until?: string;
  every?: string;
  duration?: string;
  baseline?: string | false;
  backfill?: boolean;
  out?: string;
  mask?: boolean;
}

const EXAMPLE = {
  tenant: 'plog watch dev --until "restart ready"',
  saved: "plog watch --in live.jsonl",
};

export async function runWatch(ctx: RunContext): Promise<ExitCode> {
  const { io } = ctx;
  const o = ctx.opts as WatchOptions;
  const conn = ctx.args[0];
  const input = await openInput(ctx, conn, { in: o.in, out: o.out }, EXAMPLE);
  const base = `plog watch ${input.again}`;
  const ms = (text: string | undefined, option: string) =>
    text === undefined ? undefined : parseDuration(text, option, `${base} ${option} <dur>`);
  const duration = ms(o.duration, "--duration");
  const every = ms(o.every, "--every") ?? MINUTE_MS;
  const before =
    o.baseline === false ? undefined : (ms(o.baseline, "--baseline") ?? 60 * MINUTE_MS);
  if (o.query !== undefined) checkQuery(o.query, (f) => `${base} -q ${word(f)}`);
  const conditions = o.until === undefined ? [] : parseUntil(o.until, base);
  const sources =
    o.source === undefined ? WATCH_SOURCES : parseSources(o.source, "plog watch", input.again);
  for (const c of conditions) checkSource(c, o.source, sources, base);

  const level: Level = o.level ?? "error";
  const filter = filterOf(o, level, conditions);
  const watcher = new Watcher({ level, own: o.query !== undefined, conditions });
  const tidy = printer(o.mask);
  const text = new EventFile(join(input.dir, "watch.txt"), io);
  const limit = new NewLimit(text.shown);
  const lineOf = (l: WatchLine) => `${time(l.at)} ${l.kind.padEnd(7)} ${tidy(l.text)}`;
  const say = (lines: readonly WatchLine[]) => {
    for (const l of lines) io.out(`${lineOf(l)}\n`);
  };
  /** All of them to watch.txt; in a storm of new patterns only some to stdout. */
  const tell = (lines: readonly WatchLine[], now: number) => {
    text.write(lines.map(lineOf));
    say(limit.pick(lines, now));
  };
  const print = (l: WatchLine) => {
    text.write([lineOf(l)]);
    say([l]);
  };
  let nextSum = Number.POSITIVE_INFINITY;
  const begin = (at: number) => {
    watcher.start = at;
    nextSum = at + every;
  };
  /** Says what is new up to `now`; true when a condition ends the watch. */
  const round = (now: number): boolean => {
    tell(watcher.tell(now), now);
    if (now >= nextSum) {
      const sum = watcher.sum(now);
      if (sum) print(sum);
      while (nextSum <= now) nextSum += every;
    }
    return watcher.check(now);
  };

  const job: Job = {
    ctx,
    input,
    o,
    sources,
    filter,
    watcher,
    begin,
    round,
    tell,
    print,
    duration,
    before,
  };
  let ended: Ended;
  try {
    if (input.conn !== null) ended = await fromTenant(job);
    else ended = await fromFile(job);
    tell(watcher.tell(ended.now, true), ended.now);
    say(limit.rest(ended.now));
    if (!watcher.met) watcher.check(ended.now);
    const sum = watcher.sum(ended.now);
    if (sum) print(sum);
    if (watcher.met) {
      const { condition, why } = watcher.met;
      print({ at: ended.now, kind: "UNTIL", text: `met: ${condition}, ${why}` });
    } else print({ at: ended.now, kind: "END", text: ended.why });
  } finally {
    text.close();
  }

  const so = ended.polled;
  const file = join(input.dir, "watch.json");
  const summary = {
    command: "watch",
    ...(input.conn !== null ? { conn: input.conn } : { in: input.saved }),
    sources,
    filters: { query: filter ?? null, level },
    from: utc(new Date(watcher.start)),
    to: utc(new Date(ended.now)),
    ...(conditions.length
      ? { until: { condition: o.until, met: watcher.met !== undefined, how: watcher.met?.why } }
      : {}),
    stopped_by: watcher.met ? "condition" : ended.by,
    events: watcher.events,
    counts: countsOf(watcher.total),
    logins_failing: watcher.outages.map((x) => ({
      from: utc(new Date(x.from)),
      to: x.to === undefined ? null : utc(new Date(x.to)),
      failed: x.failed,
    })),
    ...(so
      ? {
          polls: so.polls,
          requests: input.stats.requests,
          rate_limit_waits: input.stats.rateLimitWaits,
          duplicates: so.duplicates,
          errors: so.errors,
          gaps: so.gaps,
          backfill: ended.late ?? null,
        }
      : {}),
    next: nextSteps(input, watcher, ended.now),
    files: {
      events: ended.file,
      lines: text.shown,
      summary: shown(io, file),
    },
  };
  writeJsonFile(io, file, summary);
  io.err(`${JSON.stringify(summary, null, 2)}\n`);

  if (so?.failure) {
    throw new ApiError({
      message: `gave up after ${Math.round(GIVE_UP_MS / MINUTE_MS)} minutes of failed polls: ${so.failure.message.replace(/\.$/, "")}.`,
      why: "What was seen before that is in the files. The tenant or the network may be down, or other readers are using up the rate limit.",
      tries: [base],
    });
  }
  if (conditions.length && !watcher.met) {
    throw new PlogError(ExitCode.Failure, {
      message: `--until ${JSON.stringify(o.until)} wasn't met (${ended.why}).`,
      why: "Exit 1 keeps a script from going on as if it had been.",
      ...(input.conn !== null
        ? {
            tries: [
              `${base} --until ${word(o.until as string)} --duration ${o.duration ? durationText((duration as number) * 2) : "30m"}`,
            ],
          }
        : {}),
    });
  }
  return ExitCode.Done;
}

interface Job {
  ctx: RunContext;
  input: Input;
  o: WatchOptions;
  sources: readonly string[];
  filter?: string;
  watcher: Watcher;
  begin(at: number): void;
  round(now: number): boolean;
  tell(lines: readonly WatchLine[], now: number): void;
  print(l: WatchLine): void;
  duration?: number;
  before?: number;
}

interface Ended {
  now: number;
  by: "duration" | "interrupt" | "errors" | "condition" | "end of file";
  why: string;
  /** The events file. */
  file: string;
  polled?: Polled;
  late?: Backfilled;
}

function filterOf(
  o: WatchOptions,
  level: Level,
  conditions: readonly Condition[],
): string | undefined {
  const own = o.query !== undefined;
  const main = own
    ? combine(o.query, o.level ? levelFilter(o.level) : undefined)
    : watchFilter(level);
  if (main === undefined) return undefined;
  // The default filter has every condition's events but a text's; the user's own may have none.
  const more = conditions
    .filter((c) => own || c.kind === "text")
    .map(conditionFilter)
    .filter((f) => f !== undefined);
  return more.length ? [main, ...new Set(more)].map((f) => `(${f})`).join(" or ") : main;
}

function checkSource(
  c: Condition,
  given: string | undefined,
  sources: readonly string[],
  base: string,
): void {
  const needed = sourcesOf(c);
  if (given === undefined || needed.length === 0) return;
  const covered = (s: string) =>
    sources.some(
      (x) => x === s || (x.endsWith("-everything") && s.startsWith(`${x.split("-")[0]}-`)),
    );
  const missing = needed.filter((s) => !covered(s));
  if (c.kind === "restart" ? missing.length === 0 : missing.length < needed.length) return;
  throw new UsageError({
    message: `--until ${JSON.stringify(c.text)} can't be met: -c ${given} leaves out ${missing.join(" and ")}.`,
    tries: [
      `${base} --until ${word(c.text)}`,
      `${base} -c ${[...sources, ...missing].join(",")} --until ${word(c.text)}`,
    ],
  });
}

// ---- a tenant ----------------------------------------------------------------------------------

async function fromTenant(job: Job): Promise<Ended> {
  const { input, sources, filter, watcher, o, print, duration } = job;
  const { io, shared } = job.ctx;
  const target = input.target as NonNullable<Input["target"]>;
  const started = input.started;
  await checkSources(io, input.home, target, sources, (c) => `plog watch ${input.conn} -c ${c}`);
  job.begin(started.getTime());
  if (shared.verbose) io.err(`filter: ${filter ?? "none"}\n`);

  // The hour before tells what was already going on. Tail starts at the same time, and what it
  // brings waits until that is known.
  let ready = false;
  const waiting: LogEvent[] = [];
  const joiner = new Joiner();
  // Only a help: whatever stops it, the watch goes on (tail reports a refused key itself).
  const learning = learn(job)
    .catch((e: unknown) => {
      if (!(e instanceof PlogError)) throw e;
      io.err(`warning: ${e.message} So NEW may name old patterns.\n`);
    })
    .finally(() => {
      ready = true;
    });
  const drain = (now: number) => {
    for (const e of waiting.splice(0)) watcher.push(e, now);
  };

  const others = running(input.home, io).filter((t) => t.conn === input.conn);
  if (others[0]) io.err(alsoReading(io, others[0]));
  const file = new EventFile(join(input.dir, "events.jsonl"), io);
  const live = announce(input.home, io, {
    conn: input.conn as string,
    command: "watch",
    sources,
    filter: filter ?? null,
    file: file.path,
  });
  let gaps = 0;
  let quietSince = started.getTime();
  let polled: Polled;
  try {
    polled = await pollTail(
      io,
      target,
      { sources, filter, duration, started },
      {
        events(batch) {
          file.write(batch.map((b) => b.line));
          for (const b of batch) waiting.push(...joiner.push(b).map((e) => e.event));
        },
        tick(now, so) {
          live.renew();
          for (const g of so.gaps.slice(gaps)) {
            print({
              at: Date.parse(g.from),
              kind: "GAP",
              text: `until ${time(Date.parse(g.to))}: ${g.why}`,
            });
          }
          gaps = so.gaps.length;
          if (!ready) return false;
          drain(now.getTime());
          if (now.getTime() - quietSince >= MINUTE_MS) {
            quietSince = now.getTime();
            io.err(`${time(quietSince)} watching: ${so.polls} polls, ${watcher.events} events\n`);
          }
          return job.round(now.getTime());
        },
      },
    );
    await learning;
    waiting.push(...joiner.rest().map((e) => e.event));
    drain(io.now().getTime());
  } finally {
    live.end();
    file.close();
  }

  const span = { sources, filter, from: started, to: io.now() };
  let late: Backfilled | undefined;
  if (o.backfill && !polled.failure) {
    job.tell(watcher.tell(span.to.getTime(), true), span.to.getTime());
    late = await backfill(
      io,
      target,
      span,
      { written: [file.path], late: join(input.dir, "late.jsonl") },
      (e) => watcher.push(e, span.to.getTime()),
    );
    const why = late.incomplete ? `; not complete: ${late.incomplete}` : "";
    print({
      at: span.to.getTime(),
      kind: "LATE",
      text: `${late.events} of ${late.stored} stored events had not reached tail${late.events ? ` (${late.skipped} skipped, the others too recent), now in ${late.file}` : ""}${why}`,
    });
  }
  const by = polled.stoppedBy;
  const why = {
    duration: `${o.duration} passed`,
    interrupt: "stopped with Ctrl-C",
    errors: "the tenant kept failing",
    condition: "condition met",
  }[by];
  return { now: span.to.getTime(), by, why, file: file.shown, polled, late };
}

/** Reads what was going on before, so that only what isn't gets a NEW line. */
async function learn(job: Job): Promise<void> {
  const { input, before, o, sources, watcher } = job;
  if (before === undefined) return;
  const { io } = job.ctx;
  const messages = sources.filter((s) => /-(core|everything)$/.test(s) || s === "idm-access");
  const read = o.query !== undefined ? sources : messages;
  if (read.length === 0) return;
  const level = levelFilter(o.level ?? "error");
  const filter =
    o.query !== undefined ? job.filter : level && `${level} or /payload/response/statusCode sw "5"`;
  const to = input.started;
  const r = await input.read(
    {
      sources: read,
      window: { from: new Date(to.getTime() - before), to },
      filter,
      spread: BASELINE_EVENTS,
      file: "baseline.jsonl",
    },
    (e) => watcher.baseline(e),
  );
  watcher.endBaseline();
  const known = `${watcher.miner.all.length} patterns in the ${durationText(before)} before`;
  if (r.failure) {
    io.err(
      `warning: the time before couldn't be read (${r.reason}), so NEW may name old patterns\n`,
    );
  } else io.err(`known: ${known} (${r.events} events${r.sampled ? ", a sample" : ""})\n`);
}

// ---- a file ------------------------------------------------------------------------------------

async function fromFile(job: Job): Promise<Ended> {
  const { input, sources, filter, watcher, o } = job;
  const { io } = job.ctx;
  const given = input.saved as string;
  const path = resolvePath(io, given);
  const files = savedFiles(path, given, EXAMPLE.saved);
  const matches = filter === undefined ? () => true : compileFilter(filter);
  const keep = (e: LogEvent) => inSources(e, sources) && matches(e);
  const writer = () => running(input.home, io).find((t) => t.file === path);
  const writing = writer();
  if (writing) return follow(job, path, keep, () => writer() !== undefined);

  // A finished file plays through by its own times, in the steps a live watch would take.
  const played: Ended = {
    now: 0,
    by: "end of file",
    why: "end of the file",
    file: shown(io, path),
  };
  if (o.duration !== undefined) {
    throw new UsageError({
      message: "--duration is for a live watch; this file is finished and is played to its end.",
      tries: [`plog watch --in ${word(given)}`],
    });
  }
  let clock: number | undefined;
  for (const { event } of joinSplit(savedEvents(files, { bad: 0 }))) {
    if (!keep(event)) continue;
    const t = timeOf(event);
    if (!Number.isNaN(t)) {
      if (clock === undefined) {
        clock = t;
        job.begin(t);
      }
      while (clock + POLL_MS <= t) {
        clock += POLL_MS;
        if (job.round(clock)) return { ...played, now: clock };
      }
    }
    watcher.push(event, clock ?? 0);
  }
  return { ...played, now: (clock ?? io.now().getTime()) + POLL_MS };
}

/** A file a running tail still writes: what is in it is known, what is added is watched. */
async function follow(
  job: Job,
  path: string,
  keep: (e: LogEvent) => boolean,
  alive: () => boolean,
): Promise<Ended> {
  const { input, watcher, duration, o } = job;
  const { io } = job.ctx;
  const file = shown(io, path);
  const follower = new Follower(path);
  const joiner = new Joiner();
  const added = (onEvent: (e: LogEvent) => void) =>
    follower.read((event, line) => {
      for (const e of joiner.push({ event, line })) if (keep(e.event)) onEvent(e.event);
    });
  if (job.before !== undefined) {
    // A watch keeps the hour before it beside its events: what it knew, this one knows too.
    const beside = join(dirname(path), "baseline.jsonl");
    if (existsSync(beside)) {
      for (const { event } of joinSplit(savedEvents([beside], { bad: 0 }))) watcher.baseline(event);
    }
    added((e) => watcher.baseline(e));
    watcher.endBaseline();
  } else added(() => {});
  io.err(`following ${file}: ${watcher.miner.all.length} patterns known from it\n`);
  job.begin(input.started.getTime());
  const nap = napper(io, { duration, started: input.started });
  const end = (by: Ended["by"], why: string): Ended => ({ now: io.now().getTime(), by, why, file });
  try {
    for (;;) {
      // Asked before reading, so nothing it wrote at the end is left unread.
      const more = alive();
      added((e) => watcher.push(e, io.now().getTime()));
      if (job.round(io.now().getTime())) return end("condition", "condition met");
      if (nap.stopping()) return end("interrupt", "stopped with Ctrl-C");
      if (nap.over()) return end("duration", `${o.duration} passed`);
      if (!more) return end("end of file", "the run that wrote the file ended");
      await nap.wait(POLL_MS);
    }
  } finally {
    nap.done();
  }
}

function nextSteps(input: Input, w: Watcher, now: number): string[] {
  if (input.conn === null) return [];
  const window = `--from ${short(new Date(w.start - 5 * MINUTE_MS))} --to ${short(new Date(now))}`;
  const next: string[] = [];
  if (w.outages.length) next.push(`plog incident ${input.conn} ${window}`);
  const fresh = w.miner.ranked().find((p) => p.baseline === 0 && p.txid);
  if (fresh?.txid) next.push(`plog trace ${input.conn} ${word(fresh.txid)} ${window}`);
  if (w.changes.length) next.push(`plog changes ${input.conn} ${window}`);
  return next;
}
