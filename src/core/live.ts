import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Home } from "./config";
import type { Io } from "./io";
import { isPlainObject, parseJsonQuietly } from "./json";
import { HOUR_MS, MINUTE_MS } from "./time";

/**
 * Which tails and watches are running, so a second reader can use the first one's file instead of
 * polling the tenant again (ADR 0025). Each keeps a small note in <home>/live/ and renews it with
 * every poll; a note that isn't renewed belongs to a run that was killed. No process ids: they
 * mean nothing across containers that share the folder.
 */

export interface LiveTail {
  conn: string;
  command: string;
  sources: readonly string[];
  filter: string | null;
  /** Absolute path of the events file it writes. */
  file: string;
  started: string;
  renewed: string;
}

/** A poll can wait out a rate limit or retries, so only a longer silence means it's gone. */
const GONE_MS = 3 * MINUTE_MS;
const FORGET_MS = 24 * HOUR_MS;

const folder = (home: Home) => join(home.dir, "live");

export interface Announced {
  renew(): void;
  end(): void;
}

/** Notes a running tail. Best effort: a folder that can't be written never stops a tail. */
export function announce(
  home: Home,
  io: Io,
  t: Omit<LiveTail, "started" | "renewed">,
  id = Math.random().toString(36).slice(2, 8),
): Announced {
  const path = join(folder(home), `${t.conn}-${id}.json`);
  const started = io.now().toISOString();
  const renew = () => {
    try {
      mkdirSync(folder(home), { recursive: true, mode: 0o700 });
      const body = JSON.stringify({ ...t, started, renewed: io.now().toISOString() });
      writeFileSync(`${path}.new`, `${body}\n`, { mode: 0o600 });
      renameSync(`${path}.new`, path);
    } catch {
      // best effort
    }
  };
  renew();
  return { renew, end: () => rmSync(path, { force: true }) };
}

/** The tails and watches running now, oldest first. */
export function running(home: Home, io: Io): LiveTail[] {
  let names: string[];
  try {
    names = readdirSync(folder(home)).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const now = io.now().getTime();
  const out: LiveTail[] = [];
  for (const n of names) {
    const path = join(folder(home), n);
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue; // it ended just now
    }
    const parsed = parseJsonQuietly(text);
    if (!parsed.ok || !isPlainObject(parsed.value)) continue;
    const t = parsed.value as unknown as LiveTail;
    const silent = now - Date.parse(t.renewed);
    if (silent <= GONE_MS) out.push(t);
    else if (silent > FORGET_MS) rmSync(path, { force: true });
  }
  return out.sort((a, b) => a.started.localeCompare(b.started));
}
