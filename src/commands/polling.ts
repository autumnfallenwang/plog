import { ApiError } from "../core/exit";
import type { Io } from "../core/io";
import { type LogApiTarget, type LogEvent, readLogs } from "../core/logapi";
import { MINUTE_MS, SECOND_MS, utc } from "../core/time";

/**
 * The live loop behind plog tail and plog watch: pctl's tail loop (core/conn/paic_api.py,
 * stream_logs: GET /monitoring/logs/tail with the cookie, a poll every 5 s) with its traps fixed:
 * it ended for good on its first error and kept no record of what it dropped; the endpoint can
 * re-send events, and pctl kept them twice.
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

export interface Gap {
  from: string;
  to: string;
  why: string;
}

export interface Arrived {
  event: LogEvent;
  /** The event exactly as the tenant sent it. */
  line: string;
}

export interface Polled {
  polls: number;
  duplicates: number;
  errors: number;
  gaps: Gap[];
  stoppedBy: "duration" | "interrupt" | "errors" | "condition";
  /** Why it gave up, to be thrown once the summary is printed. */
  failure?: ApiError;
}

export interface PollPlan {
  sources: readonly string[];
  filter?: string;
  /** Stop after this long (ms); until Ctrl-C when missing. */
  duration?: number;
  started: Date;
}

export interface PollEvents {
  /** The events of one good poll, re-sent ones dropped. */
  events(batch: readonly Arrived[], now: Date, so: Polled): void;
  /** After every try, good or not. True ends the loop. */
  tick?(now: Date, so: Polled): boolean;
}

export async function pollTail(
  io: Io,
  target: LogApiTarget,
  plan: PollPlan,
  on: PollEvents,
): Promise<Polled> {
  const so: Polled = { polls: 0, duplicates: 0, errors: 0, gaps: [], stoppedBy: "duration" };
  const nap = napper(io, plan);
  const seen = new Set<string>();
  const order: string[] = [];
  let cookie: string | null = null;
  let lastGood = plan.started;
  let failingSince: Date | undefined;

  try {
    for (;;) {
      let page: Awaited<ReturnType<typeof readLogs>> | undefined;
      try {
        page = await readLogs(io, target, "tail", {
          sources: plan.sources,
          filter: plan.filter,
          cookie,
        });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        so.errors++;
        failingSince ??= io.now();
        if (io.now().getTime() - failingSince.getTime() >= GIVE_UP_MS) {
          so.failure = e;
          so.stoppedBy = "errors";
          return so;
        }
        io.err(`warning: ${e.message} plog keeps trying.\n`);
      }
      if (page) {
        const now = io.now();
        if (failingSince && now.getTime() - lastGood.getTime() > GAP_MS) {
          so.gaps.push({
            from: utc(lastGood),
            to: utc(now),
            why: "polls failed; events from this span may be missing",
          });
        }
        failingSince = undefined;
        lastGood = now;
        so.polls++;
        if (page.events.length >= TAIL_MAX) {
          so.gaps.push({
            from: utc(new Date(now.getTime() - POLL_MS)),
            to: utc(now),
            why: `a poll returned the tail's maximum (${TAIL_MAX.toLocaleString("en-US")} events), so some may be missing`,
          });
        }
        cookie = page.cookie ?? cookie;
        const batch: Arrived[] = [];
        for (const [n, event] of page.events.entries()) {
          // A re-sent event is the same text again (the endpoint sends it byte for byte).
          const line = page.lines[n] as string;
          if (seen.has(line)) {
            so.duplicates++;
            continue;
          }
          seen.add(line);
          order.push(line);
          if (order.length > REMEMBER) seen.delete(order.shift() as string);
          batch.push({ event, line });
        }
        on.events(batch, now, so);
      }
      if (on.tick?.(io.now(), so)) {
        so.stoppedBy = "condition";
        return so;
      }
      if (nap.stopping()) {
        so.stoppedBy = "interrupt";
        return so;
      }
      if (nap.over()) return so;
      await nap.wait(page ? POLL_MS : ERROR_WAIT_MS);
    }
  } finally {
    nap.done();
  }
}

/**
 * Waits that end early at --duration or on Ctrl-C. Ctrl-C ends the run after one last round; the
 * summary is still printed.
 */
export function napper(io: Io, plan: { duration?: number; started: Date }) {
  let stopping = false;
  let wake: (() => void) | undefined;
  const done = io.onInterrupt(() => {
    stopping = true;
    wake?.();
  });
  const elapsed = () => io.now().getTime() - plan.started.getTime();
  return {
    stopping: () => stopping,
    over: () => plan.duration !== undefined && elapsed() >= plan.duration,
    async wait(ms: number): Promise<void> {
      const left = plan.duration === undefined ? ms : Math.max(0, plan.duration - elapsed());
      if (left === 0 || stopping) return;
      const woken = new Promise<void>((r) => {
        wake = r;
      });
      await Promise.race([io.sleep(Math.min(ms, left)), woken]);
      wake = undefined;
    },
    done,
  };
}
