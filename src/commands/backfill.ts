import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { timeOf } from "../core/events";
import type { Io } from "../core/io";
import type { LogApiTarget, LogEvent } from "../core/logapi";
import { savedEvents } from "../core/saved";
import { LAG_MS, splitWindow, utc } from "../core/time";
import { fetchEvents } from "./fetch";
import { EventFile } from "./log-run";
import { napper } from "./polling";

/**
 * --backfill: what the tail endpoint skipped (docs/research/tail-late-events.md). Once the span is
 * old enough to be complete it is searched again; tail and search return an event as the same
 * bytes (live), so the lines tail didn't write are the ones it missed.
 */

export interface Backfilled {
  /** Events tail didn't bring. */
  events: number;
  /** Those of them that tail passed over: older than the newest event it did bring. */
  skipped: number;
  /** Stored events in the span. */
  stored: number;
  file: string;
  /** Why it isn't complete, if it isn't. */
  incomplete?: string;
}

const digest = (line: string) => createHash("sha1").update(line).digest("base64");

export async function backfill(
  io: Io,
  target: LogApiTarget,
  span: { sources: readonly string[]; filter?: string; from: Date; to: Date },
  files: { written: readonly string[]; late: string },
  onEvent?: (event: LogEvent) => void,
): Promise<Backfilled> {
  const late = new EventFile(files.late, io);
  const r: Backfilled = { events: 0, skipped: 0, stored: 0, file: late.shown };
  try {
    const wait = span.to.getTime() + LAG_MS - io.now().getTime();
    if (wait > 0) {
      io.err(
        `backfill: waiting ${Math.ceil(wait / 1000)} s until ${utc(new Date(span.to.getTime() + LAG_MS))}, when late events have arrived (Ctrl-C skips it)\n`,
      );
      const nap = napper(io, { started: io.now() });
      await nap.wait(wait);
      const skipped = nap.stopping();
      nap.done();
      if (skipped) return { ...r, incomplete: "skipped with Ctrl-C" };
    }
    const have = new Set<string>();
    let newest = Number.NEGATIVE_INFINITY;
    for (const { event, line } of savedEvents(
      files.written.filter((f) => existsSync(f)),
      { bad: 0 },
    )) {
      have.add(digest(line));
      newest = Math.max(newest, timeOf(event) || Number.NEGATIVE_INFINITY);
    }
    const got = await fetchEvents(
      io,
      target,
      {
        sources: span.sources,
        parts: splitWindow({ from: span.from, to: span.to }),
        filter: span.filter,
      },
      {
        onEvent: (event, line) => {
          if (have.has(digest(line))) return;
          late.write([line]);
          r.events++;
          if (timeOf(event) < newest) r.skipped++;
          onEvent?.(event);
        },
      },
    );
    r.stored = got.events;
    if (got.reason) r.incomplete = got.reason;
    return r;
  } finally {
    late.close();
  }
}
