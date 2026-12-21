import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Home } from "./config";
import { ApiError, AuthError } from "./exit";
import { send } from "./http";
import type { Io } from "./io";
import { isPlainObject } from "./json";

/**
 * The PAIC log API (`/monitoring/logs*`), read with a log API key in the `x-api-key` and
 * `x-api-secret` headers. M3 needs only the source list; search and tail join in M4 and M5.
 */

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
}

/** `GET /monitoring/logs/sources`: the sources this key can read. Also proves the key works. */
export async function listSources(io: Io, t: LogApiTarget): Promise<string[]> {
  const url = `${t.platform}/monitoring/logs/sources`;
  const reply = await send(
    io,
    { method: "GET", url, headers: { "x-api-key": t.key.id, "x-api-secret": t.key.secret } },
    { verbose: t.verbose, what: "the log source list" },
  );
  if (reply.status === 401 || reply.status === 403) {
    throw new AuthError({
      message: `the tenant refused the log API key of profile ${t.conn} (HTTP ${reply.status}).`,
      why: "The key id or secret is wrong, or the key was deleted (admin console: Tenant settings, Global settings, Log API keys).",
      tries: [`plog conn validate ${t.conn}`],
    });
  }
  const result = isPlainObject(reply.json) ? reply.json.result : undefined;
  if (reply.status === 200 && Array.isArray(result)) {
    return result.filter((s): s is string => typeof s === "string");
  }
  throw new ApiError({
    message: `unexpected answer from ${new URL(url).host} for the log source list (HTTP ${reply.status}${reply.json === undefined ? ", not JSON" : ""}).`,
    why: "Check the platform URL: it must be the tenant's base URL, such as https://openam-<tenant>.id.forgerock.io.",
  });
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

export function removeSourceCache(home: Home, conn: string): void {
  rmSync(sourceCacheFile(home, conn), { force: true });
}
