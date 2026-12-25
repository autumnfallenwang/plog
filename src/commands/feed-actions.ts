import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describeHome, findProfile, openHome, readProfiles } from "../core/config";
import { needLogKey, platformOf } from "../core/credentials";
import { ApiError, ExitCode, PlogError, UsageError } from "../core/exit";
import { checkQuery, combine, type Level, levelFilter } from "../core/filters";
import type { RequestStats } from "../core/http";
import { type Io, printJson } from "../core/io";
import { isPlainObject, parseJsonQuietly } from "../core/json";
import { checkSources, type LogApiTarget, readLogs } from "../core/logapi";
import { timeOfMark } from "../core/marks";
import { makeFolder } from "../core/outfiles";
import {
  DAY_MS,
  MINUTE_MS,
  parseDuration,
  parseTime,
  RETENTION_MS,
  SECOND_MS,
  utc,
} from "../core/time";
import type { RunContext } from "../help/spec";
import { compact, parseSources, resolvePath, shown, word } from "./log-run";

/**
 * plog feed (ADR 0021): a complete stream of the original events for log engines. It searches
 * `[cursor − overlap, now − lag]` again and again, writes each event once, and keeps its place
 * in a state file. pctl's ELK streamer used the tail loop (which skips late-stored events), sent
 * no document ids and dropped a batch on an error; the feed reads by search behind live,
 * de-duplicates by fingerprint, and resumes where it stopped.
 */

const GIVE_UP_MS = 5 * MINUTE_MS;
const ERROR_WAIT_MS = 15 * SECOND_MS;
/** A read this short prints its progress line when it's done, with the place it reached. */
const QUICK_READ_MS = 15 * SECOND_MS;
/** The longest window one read covers, so a backfill saves its place as it goes. */
const MAX_STEP_MS = DAY_MS;
const STATE_VERSION = 1;

interface FeedOptions {
  source?: string;
  query?: string;
  level?: Level;
  out?: string;
  stdout?: boolean;
  state?: string;
  from?: string;
  lag?: string;
  overlap?: string;
  every?: string;
  maxRate?: string;
  rotate?: string;
  duration?: string;
}

/** Where a feed is: everything before `cursor` has been written. */
interface FeedState {
  version: number;
  conn: string;
  sources: string[];
  filter: string | null;
  cursor: string;
  /** Where its first run started: the overlap never reaches further back. */
  start: string;
  /** Fingerprints of the events written in the overlap, with their times (ms). */
  seen: Array<[string, number]>;
  updated: string;
}

/** "100MB", "1GB", "500KB", "2048" (bytes). */
export function parseSize(text: string, base: string): number {
  const m = text.trim().match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/i);
  const unit = (m?.[2] ?? "b").toLowerCase();
  const bytes = m
    ? Number(m[1]) * ({ b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }[unit] ?? 1)
    : Number.NaN;
  if (!(bytes >= 1024)) {
    throw new UsageError({
      message: `--rotate ${text} isn't a file size plog can use.`,
      why: "A size is a number and KB, MB or GB, at least 1 KB: 100MB, 1GB.",
      tries: [`${base} --rotate 100MB`],
    });
  }
  return Math.floor(bytes);
}

function fingerprint(line: string): string {
  return createHash("sha256").update(line).digest("base64url").slice(0, 22);
}

function readState(file: string): FeedState | undefined {
  if (!existsSync(file)) return undefined;
  const parsed = parseJsonQuietly(readFileSync(file, "utf8"));
  const s = parsed.ok ? parsed.value : undefined;
  if (
    !isPlainObject(s) ||
    s.version !== STATE_VERSION ||
    typeof s.conn !== "string" ||
    !Array.isArray(s.sources) ||
    typeof s.cursor !== "string" ||
    Number.isNaN(Date.parse(s.cursor)) ||
    typeof s.start !== "string" ||
    Number.isNaN(Date.parse(s.start)) ||
    !Array.isArray(s.seen)
  ) {
    throw new PlogError(ExitCode.Failure, {
      message: `${file} isn't a feed state plog can read${parsed.ok ? "" : ` (${parsed.problem})`}.`,
      why: "plog won't guess where a feed stopped. To start over, delete it or use another folder.",
    });
  }
  return s as unknown as FeedState;
}

function writeState(io: Io, file: string, state: FeedState): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    makeFolder(io, dirname(file));
    writeFileSync(tmp, `${JSON.stringify(state)}\n`);
    renameSync(tmp, file);
  } catch (e) {
    throw new PlogError(ExitCode.Failure, {
      message: `can't write the feed state ${file} (${(e as NodeJS.ErrnoException).code ?? String(e)}).`,
    });
  }
}

/**
 * The event files: a new feed-<UTC time>.jsonl once the current one passes the size limit. They
 * get the system's usual permissions, so a shipper can read them (ADR 0028).
 */
class FeedFiles {
  private fd: number | undefined;
  private size = 0;
  readonly written: string[] = [];
  constructor(
    private readonly io: Io,
    private readonly dir: string,
    private readonly limit: number,
  ) {}
  write(lines: readonly string[]): void {
    if (lines.length === 0) return;
    const text = `${lines.join("\n")}\n`;
    const bytes = Buffer.byteLength(text);
    if (this.fd === undefined || this.size + bytes > this.limit) this.open();
    try {
      writeSync(this.fd as number, text);
    } catch (e) {
      throw new PlogError(ExitCode.Failure, {
        message: `can't write ${this.written.at(-1)} (${(e as NodeJS.ErrnoException).code ?? String(e)}).`,
      });
    }
    this.size += bytes;
  }
  private open(): void {
    this.close();
    makeFolder(this.io, this.dir);
    let path = join(this.dir, `feed-${compact(this.io.now())}.jsonl`);
    for (let i = 2; existsSync(path); i++)
      path = join(this.dir, `feed-${compact(this.io.now())}-${i}.jsonl`);
    this.fd = openSync(path, "a");
    this.size = existsSync(path) ? statSync(path).size : 0;
    this.written.push(path);
  }
  close(): void {
    if (this.fd !== undefined) closeSync(this.fd);
    this.fd = undefined;
  }
}

export async function runFeed(ctx: RunContext): Promise<ExitCode> {
  const { io, shared } = ctx;
  const verbose = shared.verbose;
  const o = ctx.opts as FeedOptions;
  const conn = ctx.args[0] as string;
  const sources = parseSources(o.source, "plog feed", conn);
  const base = `plog feed ${conn} -c ${sources.join(",")}`;
  const lag = parseDuration(o.lag ?? "2m", "--lag", `${base} --lag <dur>`);
  const overlap =
    o.overlap === "0"
      ? 0
      : parseDuration(o.overlap ?? "30s", "--overlap", `${base} --overlap <dur>`);
  const every = parseDuration(o.every ?? "1m", "--every", `${base} --every <dur>`);
  const duration =
    o.duration === undefined
      ? undefined
      : parseDuration(o.duration, "--duration", `${base} --duration <dur>`);
  const maxRate = Number(o.maxRate ?? 20);
  if (!Number.isInteger(maxRate) || maxRate < 1) {
    throw new UsageError({
      message: `--max-rate ${o.maxRate} isn't a whole number of requests a minute.`,
      tries: [`${base} --max-rate 20`],
    });
  }
  const rotate = parseSize(o.rotate ?? "100MB", base);
  if (o.query !== undefined) checkQuery(o.query, (fixed) => `${base} -q ${word(fixed)}`);
  if (o.stdout && o.out !== undefined) {
    throw new UsageError({
      message: "give -o or --stdout, not both.",
      tries: [`${base} -o ./feed`, `${base} --stdout --state ./feed-state.json`],
    });
  }
  if (o.stdout && o.state === undefined) {
    throw new UsageError({
      message: "--stdout needs --state: a file where the feed keeps its place between runs.",
      tries: [`${base} --stdout --state ./${conn}-feed-state.json`],
    });
  }
  const level: Level = o.level ?? "all";
  const filter = combine(o.query, levelFilter(level)) ?? null;
  const dir = o.stdout ? undefined : resolvePath(io, o.out ?? `plog-out/${conn}-feed`);
  const stateFile = resolvePath(io, o.state ?? join(dir as string, "feed-state.json"));

  const home = openHome(shared, io);
  if (verbose) io.err(`home: ${describeHome(home)}\n`);
  const profile = findProfile(readProfiles(home, io), conn, home, "plog feed");
  const key = needLogKey(conn, profile, io, "plog feed");
  const stats: RequestStats = { requests: 0, rateLimitWaits: 0 };
  const target: LogApiTarget = { conn, platform: platformOf(profile), key, verbose, stats };

  // Where to start: the state file, else --from, else now − lag.
  const started = io.now();
  const saved = readState(stateFile);
  if (
    saved &&
    (saved.conn !== conn ||
      saved.sources.join(",") !== sources.join(",") ||
      saved.filter !== filter)
  ) {
    throw new UsageError({
      message: `${shown(io, stateFile)} belongs to another feed (${saved.conn} -c ${saved.sources.join(",")}${saved.filter ? ` with a filter` : ""}).`,
      why: "One state file follows one set of sources and filters. Use another folder, or delete the state file to start this one over.",
      tries: [`${base} -o ./plog-out/${conn}-feed-2`],
    });
  }
  if (saved && o.from !== undefined) {
    throw new UsageError({
      message: `--from conflicts with the saved state: this feed already reached ${saved.cursor}.`,
      why: "A feed continues from its state file. To start again from --from, delete the state file.",
      tries: [base],
    });
  }
  let cursor: number;
  if (saved) cursor = Date.parse(saved.cursor);
  else if (o.from !== undefined) {
    cursor = parseTime(
      timeOfMark(io, o.from, "--from") as string,
      "--from",
      (v) => `${base} --from ${v}`,
    ).getTime();
    const edge = started.getTime() - RETENTION_MS;
    if (cursor < edge) {
      io.err(
        `warning: --from is older than the 30 days the tenant keeps logs; starting at ${utc(new Date(edge))}.\n`,
      );
      cursor = edge;
    }
  } else cursor = started.getTime() - lag;
  const firstCursor = cursor;
  const start = saved ? Date.parse(saved.start) : cursor;
  const seen = new Map<string, number>(saved?.seen ?? []);
  await checkSources(io, home, target, sources, (fixed) => `plog feed ${conn} -c ${fixed}`);
  const files = dir ? new FeedFiles(io, dir, rotate) : undefined;

  const save = () =>
    writeState(io, stateFile, {
      version: STATE_VERSION,
      conn,
      sources,
      filter,
      cursor: new Date(cursor).toISOString(),
      start: new Date(start).toISOString(),
      seen: [...seen.entries()],
      updated: io.now().toISOString(),
    });
  if (verbose) {
    io.err(
      `feed: from ${utc(new Date(cursor))}${saved ? " (the saved state)" : ""}; lag ${o.lag ?? "2m"}, overlap ${o.overlap ?? "30s"}, every ${o.every ?? "1m"}, at most ${maxRate} requests a minute\n`,
    );
    io.err(
      `filter: ${filter ?? "none"}; ${dir ? `files in ${shown(io, dir)}` : "events on stdout"}; state ${shown(io, stateFile)}\n`,
    );
  }

  // Ctrl-C ends the run at the next safe point; the state is already saved after every page.
  let stopping = false;
  let wake: (() => void) | undefined;
  const undo = io.onInterrupt(() => {
    stopping = true;
    wake?.();
  });
  const elapsed = () => io.now().getTime() - started.getTime();
  const nap = async (ms: number) => {
    const left = duration === undefined ? ms : Math.max(0, duration - elapsed());
    if (left <= 0 || stopping) return;
    await Promise.race([io.sleep(Math.min(ms, left)), new Promise<void>((r) => (wake = r))]);
    wake = undefined;
  };
  const sent: number[] = [];
  let capWaits = 0;
  const timeUp = () => duration !== undefined && elapsed() >= duration;
  /**
   * Waits until a request fits under --max-rate; false if the run should stop instead. Running
   * out of --duration stops the waiting, never a read that fits now (the last read is the point).
   */
  const underCap = async (): Promise<boolean> => {
    for (;;) {
      if (stopping) return false;
      const now = io.now().getTime();
      while (sent.length && (sent[0] as number) <= now - MINUTE_MS) sent.shift();
      if (sent.length < maxRate) return true;
      if (timeUp()) return false;
      capWaits++;
      await waitWithProgress((sent[0] as number) + MINUTE_MS - now + 1, nap);
    }
  };

  let events = 0;
  let repeats = 0;
  let pages = 0;
  let errors = 0;
  let behindMax = 0;
  let lastProgress = started.getTime();
  let readStarted = lastProgress;
  let failingSince: number | undefined;
  let stoppedBy: "duration" | "interrupt" | "errors" = "duration";
  let failure: ApiError | undefined;
  let eventsAtProgress = 0;

  /** How many seconds the cursor is behind now − lag; the most goes into the summary. */
  const behind = (): number => {
    const seconds = Math.round((io.now().getTime() - lag - cursor) / 1000);
    behindMax = Math.max(behindMax, seconds);
    return Math.max(0, seconds);
  };
  const progress = () => {
    const t = io.now().getTime();
    while (sent.length && (sent[0] as number) <= t - MINUTE_MS) sent.shift();
    io.err(
      `${utc(new Date(t)).slice(11, 16)} cursor ${utc(new Date(cursor)).slice(11, 19)}, ${behind()}s behind now − lag | +${(events - eventsAtProgress).toLocaleString("en-US")} events (${events.toLocaleString("en-US")} in all) | ${sent.length} requests in the last minute\n`,
    );
    lastProgress = t;
    eventsAtProgress = events;
  };
  /**
   * A line a minute, also in the middle of a read: catching up on a busy source takes many pages
   * and waits, and a feed that says nothing for 20 minutes looks stuck.
   */
  const lineDue = () => Math.max(lastProgress + MINUTE_MS, readStarted + QUICK_READ_MS);
  const progressWhenDue = () => {
    if (io.now().getTime() >= lineDue()) progress();
  };
  /** Waits, stopping to print the line that falls due more than `spare` before the end. */
  async function waitWithProgress(
    ms: number,
    sleep: (ms: number) => Promise<void>,
    spare = 0,
  ): Promise<void> {
    let left = ms;
    while (left > 0) {
      const due = Math.max(1, lineDue() - io.now().getTime());
      const step = due + spare < left ? due : left;
      await sleep(step);
      left -= step;
      if (left > 0) progressWhenDue();
    }
  }
  /** For the requests: their waits for the rate limit and between retries count too. */
  const readingIo: Io = { ...io, sleep: (ms) => waitWithProgress(ms, (n) => io.sleep(n)) };

  const writeLines = (lines: string[]) => {
    if (lines.length === 0) return;
    if (files) files.write(lines);
    else io.out(`${lines.join("\n")}\n`);
  };

  try {
    for (;;) {
      let retrySoon = false;
      const now = io.now().getTime();
      const end = now - lag;
      readStarted = now;
      behind();
      // Read the window in steps of at most a day, saving the place after every page.
      while (cursor < end && !stopping) {
        // One query per step: a paging cookie belongs to its query, so the window stays fixed,
        // and the whole window, overlap included, stays within the tenant's 24 hours.
        const stepFrom = Math.max(cursor - overlap, start);
        const stepEnd = Math.min(end, stepFrom + MAX_STEP_MS);
        let cookie: string | null = null;
        let ok = true;
        do {
          if (!(await underCap())) break;
          let page: Awaited<ReturnType<typeof readLogs>>;
          try {
            sent.push(io.now().getTime());
            page = await readLogs(readingIo, target, "logs", {
              sources,
              from: new Date(stepFrom),
              to: new Date(stepEnd),
              filter: filter ?? undefined,
              cookie,
            });
          } catch (e) {
            if (!(e instanceof ApiError)) throw e;
            errors++;
            failingSince ??= io.now().getTime();
            if (io.now().getTime() - failingSince >= GIVE_UP_MS) {
              failure = e;
              stoppedBy = "errors";
              throw e;
            }
            io.err(`warning: ${e.message} plog keeps trying.\n`);
            ok = false;
            break;
          }
          failingSince = undefined;
          pages++;
          const lines: string[] = [];
          let last = cursor;
          for (const [i, ev] of page.events.entries()) {
            const line = page.lines[i] as string;
            const t = typeof ev.timestamp === "string" ? Date.parse(ev.timestamp) : Number.NaN;
            const fp = fingerprint(line);
            if (seen.has(fp)) {
              repeats++;
              continue;
            }
            seen.set(fp, Number.isNaN(t) ? cursor : t);
            lines.push(line);
            if (!Number.isNaN(t)) last = Math.max(last, t);
          }
          writeLines(lines);
          events += lines.length;
          cookie = page.cookie;
          // Everything before the newest event read is written (results come oldest first).
          if (cookie) cursor = Math.max(cursor, last);
          else cursor = stepEnd;
          for (const [fp, t] of seen) if (t < cursor - overlap) seen.delete(fp);
          save();
          behind();
          progressWhenDue();
        } while (cookie && !stopping);
        if (!ok) {
          retrySoon = true;
          break;
        }
        if (cookie) break; // stopped mid-step: the state holds the place
        if (timeUp() && cursor < end && sent.length >= maxRate) break;
      }
      if (io.now().getTime() - lastProgress >= MINUTE_MS) progress();
      if (stopping) {
        stoppedBy = "interrupt";
        break;
      }
      if (timeUp()) break;
      // The next read prints the line that falls due right as this wait ends.
      await waitWithProgress(retrySoon ? ERROR_WAIT_MS : every, nap, QUICK_READ_MS);
    }
  } catch (e) {
    if (!(e instanceof ApiError) || !failure) throw e;
  } finally {
    undo();
    files?.close();
  }

  const summary = {
    command: "feed",
    conn,
    sources,
    filters: { query: filter, level },
    from: utc(new Date(firstCursor)),
    to: utc(new Date(cursor)),
    events,
    repeats_skipped: repeats,
    pages,
    requests: stats.requests,
    rate_limit_waits: stats.rateLimitWaits,
    cap_waits: capWaits,
    behind_max_seconds: behindMax,
    errors,
    stopped_by: stoppedBy,
    files: files ? files.written.map((f) => shown(io, f)) : "stdout",
    state: shown(io, stateFile),
  };
  if (o.stdout) io.err(`${JSON.stringify(summary, null, 2)}\n`);
  else printJson(io, summary);
  if (failure) {
    throw new ApiError({
      message: `gave up after ${GIVE_UP_MS / MINUTE_MS} minutes of failed requests: ${failure.message.replace(/\.$/, "")}.`,
      why: "Everything before the cursor is written and the state is saved: run the same command again to continue.",
      tries: [base],
    });
  }
  return ExitCode.Done;
}
