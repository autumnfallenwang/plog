import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Home } from "./config";
import { ApiError, AuthError, UsageError } from "./exit";
import { type RequestStats, send } from "./http";
import type { Io } from "./io";
import { isPlainObject, parseJsonQuietly } from "./json";
import { rawArrayElements } from "./rawjson";
import { closest } from "./suggest";

/**
 * The PAIC log API (`/monitoring/logs*`), read with a log API key in the `x-api-key` and
 * `x-api-secret` headers: the source list, stored events (search) and the tail (tail). The
 * requests are pctl's (core/conn/paic_api.py, fetch_logs and tail_logs); the pacing isn't: pctl
 * sent as fast as the answers came and only backed off on a 429.
 */

/** The most events a page can hold; pctl's default and the tenant's maximum. */
export const PAGE_SIZE = 1000;
/**
 * Requests left to other readers: plog pauses when the tenant says this many or fewer remain
 * (X-RateLimit-Remaining). The 60 a minute are shared by every reader of the environment; on the
 * live tenant others were using about half.
 */
export const RESERVE = 10;
/**
 * The pause for each request the count is under the reserve (ADR 0022). The limit is a rolling
 * one: places come free all the time (live: 9 left became 26 within 9 s), while
 * X-RateLimit-Reset always says about 60 s from now, so waiting for it stopped plog for a minute.
 */
const PACE_STEP_MS = 2000;

export interface LogKey {
  id: string;
  secret: string;
}

export interface LogApiTarget {
  /** Profile name, for messages. */
  conn: string;
  platform: string;
  key: LogKey;
  verbose: boolean;
  stats?: RequestStats;
}

/** `GET /monitoring/logs/sources`: the sources this key can read. Also proves the key works. */
export async function listSources(io: Io, t: LogApiTarget): Promise<string[]> {
  const url = `${t.platform}/monitoring/logs/sources`;
  const reply = await send(
    io,
    { method: "GET", url, headers: { "x-api-key": t.key.id, "x-api-secret": t.key.secret } },
    { verbose: t.verbose, what: "the log source list", stats: t.stats },
  );
  if (reply.status === 401 || reply.status === 403) throw refused(t.conn, reply.status);
  const result = isPlainObject(reply.json) ? reply.json.result : undefined;
  if (reply.status === 200 && Array.isArray(result)) {
    return result.filter((s): s is string => typeof s === "string");
  }
  throw new ApiError({
    message: `unexpected answer from ${new URL(url).host} for the log source list (HTTP ${reply.status}${reply.json === undefined ? ", not JSON" : ""}).`,
    why: "Check the platform URL: it must be the tenant's base URL, such as https://openam-<tenant>.id.forgerock.io.",
  });
}

function refused(conn: string, status: number): AuthError {
  return new AuthError({
    message: `the tenant refused the log API key of profile ${conn} (HTTP ${status}).`,
    why: "The key id or secret is wrong, or the key was deleted (admin console: Tenant settings, Global settings, Log API keys).",
    tries: [`plog conn validate ${conn}`],
  });
}

// ---- events: GET /monitoring/logs and /monitoring/logs/tail -----------------------------------

/** An event as the tenant returns it: timestamp, type, source, payload (JSON or text). */
export interface LogEvent {
  timestamp?: string;
  type?: string;
  source?: string;
  payload?: unknown;
  [field: string]: unknown;
}

export interface LogQuery {
  sources: readonly string[];
  from?: Date;
  to?: Date;
  /** _queryFilter. */
  filter?: string;
  txid?: string;
  cookie?: string | null;
}

export interface LogPage {
  events: LogEvent[];
  /** Each event's text exactly as the tenant sent it, one line each (same order as events). */
  lines: string[];
  /** _pagedResultsCookie for the next page, or null on the last one. */
  cookie: string | null;
}

/**
 * One page of stored events (`logs`) or one poll of the tail (`tail`). Several sources go in one
 * request, comma-joined (checked live). Pauses afterwards when the rate limit runs low.
 */
export async function readLogs(
  io: Io,
  t: LogApiTarget,
  endpoint: "logs" | "tail",
  q: LogQuery,
): Promise<LogPage> {
  const url = new URL(`${t.platform}/monitoring/logs${endpoint === "tail" ? "/tail" : ""}`);
  url.searchParams.set("source", q.sources.join(","));
  if (endpoint === "logs") {
    if (q.from) url.searchParams.set("beginTime", q.from.toISOString());
    if (q.to) url.searchParams.set("endTime", q.to.toISOString());
    url.searchParams.set("_pageSize", String(PAGE_SIZE));
  }
  if (q.txid) url.searchParams.set("transactionId", q.txid);
  if (q.filter) url.searchParams.set("_queryFilter", q.filter);
  if (q.cookie) url.searchParams.set("_pagedResultsCookie", q.cookie);
  const reply = await send(
    io,
    {
      method: "GET",
      url: url.toString(),
      headers: { "x-api-key": t.key.id, "x-api-secret": t.key.secret },
    },
    { verbose: t.verbose, what: endpoint === "tail" ? "the tail" : "log events", stats: t.stats },
  );
  if (reply.status === 401 || reply.status === 403) throw refused(t.conn, reply.status);
  const body = isPlainObject(reply.json) ? reply.json : undefined;
  if (reply.status === 400) {
    const said = Array.isArray(body?.errors) ? String(body.errors[0]) : reply.text.slice(0, 200);
    throw new UsageError({
      message: `the tenant refused the request: ${said.replace(/\.$/, "")}.`,
      why: "plog checks sources, windows and filters before sending, so this is either new tenant behaviour or a plog bug: run with -v and report it.",
    });
  }
  if (reply.status === 200 && body && Array.isArray(body.result)) {
    await pace(io, reply.headers, t);
    const cookie = typeof body.pagedResultsCookie === "string" ? body.pagedResultsCookie : null;
    const events = body.result as LogEvent[];
    const raw = rawArrayElements(reply.text, "result");
    const lines = raw?.length === events.length ? raw : events.map((e) => JSON.stringify(e));
    return { events, lines, cookie: cookie || null };
  }
  throw new ApiError({
    message: `unexpected answer from ${url.host} for ${endpoint === "tail" ? "the tail" : "log events"} (HTTP ${reply.status}${reply.json === undefined ? ", not JSON" : ""}).`,
    why: "Check the platform URL: it must be the tenant's base URL, such as https://openam-<tenant>.id.forgerock.io.",
  });
}

/** A short pause, longer the fewer requests are left; the next answer brings a new count. */
async function pace(io: Io, headers: Headers, t: LogApiTarget): Promise<void> {
  const remaining = Number(headers.get("x-ratelimit-remaining"));
  const reset = Number(headers.get("x-ratelimit-reset"));
  if (!Number.isFinite(remaining) || remaining > RESERVE || !Number.isFinite(reset)) return;
  const untilReset = Math.max(reset * 1000 - io.now().getTime() + 1000, 0);
  const ms = Math.min((RESERVE + 1 - Math.max(remaining, 0)) * PACE_STEP_MS, untilReset);
  if (ms <= 0) return;
  if (t.stats) t.stats.rateLimitWaits++;
  if (t.verbose) {
    io.err(
      `  ${remaining} requests left this minute: pausing ${Math.round(ms / 100) / 10} s so other readers keep their share\n`,
    );
  }
  await io.sleep(ms);
}

// ---- the source cache: <home>/cache/sources-<name>.json ---------------------------------------

export function sourceCacheFile(home: Home, conn: string): string {
  return join(home.dir, "cache", `sources-${conn}.json`);
}

/**
 * Keeps the list so search can check source names without spending one of the shared requests
 * (design.md, search). A cache that can't be written is only a lost shortcut: -v says so.
 */
export function writeSourceCache(
  io: Io,
  home: Home,
  conn: string,
  sources: readonly string[],
  verbose: boolean,
): void {
  const file = sourceCacheFile(home, conn);
  try {
    mkdirSync(join(home.dir, "cache"), { recursive: true, mode: 0o700 });
    const body = { conn, fetched_at: io.now().toISOString(), sources };
    writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
  } catch (e) {
    if (verbose) io.err(`  couldn't write the source cache ${file}: ${String(e)}\n`);
  }
}

export function readSourceCache(home: Home, conn: string): string[] | undefined {
  try {
    const parsed = parseJsonQuietly(readFileSync(sourceCacheFile(home, conn), "utf8"));
    const sources = parsed.ok && isPlainObject(parsed.value) ? parsed.value.sources : undefined;
    return Array.isArray(sources) && sources.every((s) => typeof s === "string")
      ? sources
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks source names against the tenant's own list: the cached one first, and the tenant's only
 * when a name isn't in it (then the cache is refreshed). pctl sent any name and defaulted -c to
 * idm-config. `retry` rebuilds the command with fixed sources, for the error.
 */
export async function checkSources(
  io: Io,
  home: Home,
  t: LogApiTarget,
  wanted: readonly string[],
  retry: (sources: string) => string,
): Promise<void> {
  const cached = readSourceCache(home, t.conn);
  if (cached && wanted.every((s) => cached.includes(s))) return;
  if (t.verbose)
    io.err(`source list: ${cached ? "a name isn't in the cache; " : ""}asking the tenant\n`);
  const known = await listSources(io, t);
  writeSourceCache(io, home, t.conn, known, t.verbose);
  const unknown = wanted.filter((s) => !known.includes(s));
  if (unknown.length === 0) return;
  const first = unknown[0] as string;
  const guess = closest(first, known);
  const fixed = wanted.map((s) => (known.includes(s) ? s : (closest(s, known) ?? s)));
  throw new UsageError({
    message: `unknown source ${unknown.join(", ")}${guess ? ` (did you mean ${guess}?)` : ""}.`,
    why: `The tenant's sources: ${known.join(", ")}.`,
    tries: guess ? [retry(fixed.join(","))] : ["plog help sources"],
  });
}

export function removeSourceCache(home: Home, conn: string): void {
  rmSync(sourceCacheFile(home, conn), { force: true });
}
