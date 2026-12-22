import { timeOf } from "./events";
import { TEXT_SOURCES } from "./filters";
import { isPlainObject, parseJsonQuietly } from "./json";
import type { LogEvent } from "./logapi";

/**
 * Split entries: the tenant stores a JSON event too large for one entry as two text/plain entries
 * (Ping's docs). The files keep both as sent; what plog analyses is the whole event (ADR 0027).
 * Neither the halves' order nor their times are documented, so a join has to prove itself.
 */

/** The halves of one event are stored together; further apart, they are two events' halves. */
const APART_MS = 5000;
/** Halves kept waiting for a partner, per source. */
const WAITING = 200;

export interface Entry {
  event: LogEvent;
  line: string;
}

/**
 * Every source but idm-core is JSON (live), so a text event from one of them is a fragment of a
 * split entry.
 */
export function isFragment(e: LogEvent): boolean {
  return e.type === "text/plain" && typeof e.source === "string" && !TEXT_SOURCES.has(e.source);
}

export class Joiner {
  /** Events put together so far. */
  joined = 0;
  private readonly waiting = new Map<string, Entry[]>();

  /** What can be read now: the event itself, a whole one its second half completed, or nothing. */
  push(entry: Entry): Entry[] {
    if (!isFragment(entry.event) || typeof entry.event.payload !== "string") return [entry];
    // A text that is a JSON object by itself is nobody's half.
    if (objectIn(entry.event.payload)) return [entry];
    const source = entry.event.source as string;
    const list = this.waiting.get(source) ?? [];
    this.waiting.set(source, list);
    const found = partner(list, entry);
    if (found) {
      list.splice(found.at, 1);
      this.joined++;
      return [found.whole];
    }
    list.push(entry);
    return list.length > WAITING ? list.splice(0, 1) : [];
  }

  /** The halves whose partner never came, oldest first, as they are. */
  rest(): Entry[] {
    const left = [...this.waiting.values()].flat();
    this.waiting.clear();
    return left.sort((a, b) => timeOf(a.event) - timeOf(b.event));
  }
}

/** Entries in order, with the split ones joined; the count is in `joiner` afterwards. */
export function* joinSplit(entries: Iterable<Entry>, joiner = new Joiner()): Generator<Entry> {
  for (const e of entries) yield* joiner.push(e);
  yield* joiner.rest();
}

/**
 * The nearest in time that makes a JSON object with this one. Two saves of one object can be cut
 * at the same place, so with two equally near none is taken: a mix would be an event nobody sent.
 */
function partner(list: readonly Entry[], entry: Entry): { at: number; whole: Entry } | undefined {
  const near = list
    .map((e, at) => ({ e, at, apart: Math.abs(timeOf(e.event) - timeOf(entry.event)) }))
    .filter((c) => c.apart <= APART_MS)
    .sort((a, b) => a.apart - b.apart);
  let best: { at: number; apart: number; whole: Entry } | undefined;
  for (const c of near) {
    if (best && c.apart > best.apart) break;
    const whole = join(c.e, entry) ?? join(entry, c.e);
    if (!whole) continue;
    if (best) return undefined;
    best = { at: c.at, apart: c.apart, whole };
  }
  return best;
}

function join(first: Entry, second: Entry): Entry | undefined {
  const payload = objectIn(`${first.event.payload}${second.event.payload}`);
  if (!payload) return undefined;
  const event: LogEvent = { ...first.event, type: "application/json", payload };
  return { event, line: JSON.stringify(event) };
}

function objectIn(text: string): Record<string, unknown> | undefined {
  // Cheap to refuse: most pairs don't even begin and end like an object.
  if (!/^\s*\{/.test(text) || !/\}\s*$/.test(text.slice(-64))) return undefined;
  const parsed = parseJsonQuietly(text);
  return parsed.ok && isPlainObject(parsed.value) ? parsed.value : undefined;
}
