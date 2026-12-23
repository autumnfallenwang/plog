import { UsageError } from "./exit";

/**
 * Time input and windows (ADR 0007, ADR 0018). pctl took a date alone or a time without a zone as
 * UTC and let --days (default 1) override --from/--to; plog refuses both and never assumes a window.
 * The splitting into 24-hour requests and the 30-day retention clamp are pctl's
 * (services/conn/log_service.py, _calculate_time_windows), checked live: 24 h works, 25 h is a 400,
 * and a window older than 30 days answers 200 with nothing in it, so plog skips it and says so.
 */

export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
/** The longest window one request may cover. */
export const MAX_REQUEST_MS = DAY_MS;
export const RETENTION_MS = 30 * DAY_MS;
/** How late events reach the API, in words: the same ones wherever plog says it. */
export const LATE = "usually within a minute, sometimes only after 3";
export const LAG_MS = 3 * MINUTE_MS;
/** A --to this far ahead is allowed, for clock skew. */
export const SKEW_MS = MINUTE_MS;

const UNITS: Record<string, number> = { s: SECOND_MS, m: MINUTE_MS, h: HOUR_MS, d: DAY_MS };

/** "2026-12-16T11:05:00Z": UTC, without milliseconds when there are none. */
export function utc(d: Date): string {
  return d.toISOString().replace(/\.000Z$/, "Z");
}

/** The same instant on this machine's clock, for -v: "2026-12-16 06:05:00 -05:00". */
export function local(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0");
  const mm = String(Math.abs(off) % 60).padStart(2, "0");
  const t = new Date(d.getTime() + off * MINUTE_MS).toISOString().slice(0, 19).replace("T", " ");
  return `${t} ${sign}${hh}:${mm}`;
}

/** "30m", "2h", "3d" → milliseconds. */
export function parseDuration(text: string, option: string, example: string): number {
  const m = text.trim().match(/^(\d+)\s*([smhd])$/i);
  const ms = m ? Number(m[1]) * (UNITS[(m[2] as string).toLowerCase()] as number) : Number.NaN;
  if (!m || !(ms > 0)) {
    const bare = /^\d+$/.test(text.trim());
    throw new UsageError({
      message: `${option} ${text}: ${bare ? "needs a unit" : "isn't a duration"}.`,
      why: "A duration is a whole number and a unit: s, m, h or d (30m, 2h, 3d).",
      tries: [example.replace("<dur>", bare ? `${text.trim()}m` : "30m")],
    });
  }
  return ms;
}

const ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

/** What a time as typed is, or what is wrong with it and what it could have meant. */
type Read =
  | { date: Date }
  | { wrong: { message: string; why?: string }; meant: Date[] /** the likeliest first */ };

/** An ISO 8601 time with a zone. A date alone or a time without a zone is refused (ADR 0018). */
function readTime(text: string, option: string): Read {
  const m = text.trim().match(ISO);
  if (!m) {
    return {
      wrong: {
        message: `${option} ${text} isn't a time plog can read.`,
        why: "Times are ISO 8601 with a zone: 2026-12-16T11:05:00Z, or 2026-12-16T06:05:00-05:00.",
      },
      meant: [],
    };
  }
  const [, y, mo, d, h = "00", mi = "00", s = "00", frac = "", zone] = m;
  const isReal =
    Number(mo) >= 1 && Number(mo) <= 12 && validDay(y, mo, d) && Number(h) < 24 && Number(mi) < 60;
  if (!isReal || Number(s) > 59) {
    return { wrong: { message: `${option} ${text} isn't a real time.` }, meant: [] };
  }
  const clock = `${y}-${mo}-${d}T${h}:${mi}:${s}${frac}`;
  if (m[4] === undefined) {
    // A window "to" a day most likely means all of it.
    const day = Date.parse(`${clock}Z`) + (option === "--to" ? DAY_MS : 0);
    return {
      wrong: {
        message: `${option} ${text} is a date without a time.`,
        why: "plog doesn't guess the time of day or the zone; give both.",
      },
      meant: [new Date(day)],
    };
  }
  if (!zone) {
    return {
      wrong: {
        message: `${option} ${text} has no zone.`,
        why: "Whether it means UTC or local time is a guess that can shift the window by hours, so plog doesn't guess. Add Z for UTC, or the offset.",
      },
      // In UTC, and on this machine's clock.
      meant: [new Date(`${clock}Z`), new Date(clock)],
    };
  }
  const z = zone.toUpperCase() === "Z" ? "Z" : zone.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
  return { date: new Date(`${clock}${z}`) };
}

/** One time on its own; the window of a search is read as a whole (resolveWindow). */
export function parseTime(text: string, option: string, example: (value: string) => string): Date {
  const r = readTime(text, option);
  if ("date" in r) return r.date;
  const meant = r.meant.length ? [...new Set(r.meant.map(utc))] : ["2026-12-16T11:05:00Z"];
  throw new UsageError({ ...r.wrong, tries: meant.map(example) });
}

/**
 * Windows to suggest for what was typed, as `--from … --to …`. Each of them runs: it starts before
 * it ends and doesn't end in the future. A time typed in full stays as it was typed.
 */
function windowsLike(from: string | undefined, to: string | undefined, now: Date): string[] {
  const minute = (t: number) => Math.floor(t / MINUTE_MS) * MINUTE_MS;
  type End = { at: number; text: string };
  const end = (at: number): End => ({ at, text: utc(new Date(at)) });
  const ends = (text: string | undefined, option: string): Array<End | undefined> => {
    if (text === undefined) return [undefined];
    const r = readTime(text, option);
    if ("date" in r) return [{ at: r.date.getTime(), text }];
    return r.meant.length ? r.meant.map((d) => end(d.getTime())) : [undefined];
  };
  const starts = ends(from, "--from");
  const stops = ends(to, "--to");
  const latest = end(minute(now.getTime()));
  const out = new Set<string>();
  for (let i = 0; i < Math.max(starts.length, stops.length); i++) {
    const given = { from: starts[i] ?? starts[0], to: stops[i] ?? stops[0] };
    // The other way round, when that is all that is wrong.
    const swap = given.from && given.to && given.from.at > given.to.at;
    let [a, b] = swap ? [given.to, given.from] : [given.from, given.to];
    if (!b || b.at > now.getTime() + SKEW_MS) b = latest;
    a ??= end(b.at - HOUR_MS);
    if (a.at === b.at && b.at + HOUR_MS <= now.getTime()) b = end(b.at + HOUR_MS);
    if (a.at < b.at) out.add(`--from ${a.text} --to ${b.text}`);
  }
  if (out.size === 0) out.add(`--from ${end(latest.at - HOUR_MS).text} --to ${latest.text}`);
  return [...out];
}

function validDay(y = "", mo = "", d = ""): boolean {
  const days = new Date(Date.UTC(Number(y), Number(mo), 0)).getUTCDate();
  return Number(d) >= 1 && Number(d) <= days;
}

export interface WindowInput {
  since?: string;
  from?: string;
  to?: string;
}

export interface Window {
  from: Date;
  to: Date;
}

/**
 * The one window a search covers: --since (ending now) or --from with --to. Exactly one form,
 * never a default. `base` is the command so far, for the corrected commands in errors.
 */
export function resolveWindow(input: WindowInput, now: Date, base: string): Window {
  const { since, from, to } = input;
  const command = base.match(/^plog (\S+)/)?.[1] ?? "search";
  const windows = () => windowsLike(from, to, now).map((w) => `${base} ${w}`);
  if (since === undefined && from === undefined && to === undefined) {
    throw new UsageError({
      message: `${command} needs a time window.`,
      why: "plog never assumes one, so a result can't silently cover the wrong period.",
      tries: [`${base} --since 30m`, ...windows()],
    });
  }
  if (since !== undefined && (from !== undefined || to !== undefined)) {
    throw new UsageError({
      message: "give --since, or --from with --to, not both.",
      why: "Two windows can't both be searched; plog won't pick one for you.",
      tries: [`${base} --since ${since}`, ...windows()],
    });
  }
  if (since !== undefined) {
    const ms = parseDuration(since, "--since", `${base} --since <dur>`);
    if (ms > RETENTION_MS) {
      throw new UsageError({
        message: `--since ${since} reaches past the 30 days the tenant keeps logs.`,
        tries: [`${base} --since 30d`],
      });
    }
    return { from: new Date(now.getTime() - ms), to: now };
  }
  if (from === undefined || to === undefined) {
    const given = from === undefined ? "--to" : "--from";
    throw new UsageError({
      message: `${given} needs ${given === "--to" ? "--from" : "--to"} as well.`,
      why: "A window has a start and an end; for one that ends now, use --since.",
      tries: [...windows(), `${base} --since 1h`],
    });
  }
  const [first, last] = [readTime(from, "--from"), readTime(to, "--to")];
  if (!("date" in first)) throw new UsageError({ ...first.wrong, tries: windows() });
  if (!("date" in last)) throw new UsageError({ ...last.wrong, tries: windows() });
  const [f, t] = [first.date, last.date];
  if (f.getTime() >= t.getTime()) {
    throw new UsageError({
      message: `--from ${from} isn't before --to ${to}.`,
      tries: windows(),
    });
  }
  if (t.getTime() > now.getTime() + SKEW_MS) {
    throw new UsageError({
      message: `--to ${to} is in the future (now is ${utc(now)}).`,
      why: "Logs that don't exist yet can't be searched; for a window ending now, use --since.",
      tries: windows(),
    });
  }
  return { from: f, to: t };
}

/** The part of a window inside retention, and the part skipped (pctl's clamp). */
export function clampToRetention(w: Window, now: Date): { kept?: Window; skipped?: Window } {
  const edge = new Date(now.getTime() - RETENTION_MS);
  if (w.from.getTime() >= edge.getTime()) return { kept: w };
  if (w.to.getTime() <= edge.getTime()) return { skipped: w };
  return { kept: { from: edge, to: w.to }, skipped: { from: w.from, to: edge } };
}

/** 24-hour requests, oldest first (pctl's windows). */
export function splitWindow(w: Window): Window[] {
  const parts: Window[] = [];
  for (let start = w.from.getTime(); start < w.to.getTime(); start += MAX_REQUEST_MS) {
    parts.push({
      from: new Date(start),
      to: new Date(Math.min(start + MAX_REQUEST_MS, w.to.getTime())),
    });
  }
  return parts;
}
