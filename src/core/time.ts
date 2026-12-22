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
/** Events reach the API 1–3 minutes late. */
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

/** An ISO 8601 time with a zone. A date alone or a time without a zone is refused (ADR 0018). */
export function parseTime(text: string, option: string, example: (value: string) => string): Date {
  const m = text.trim().match(ISO);
  if (!m) {
    throw new UsageError({
      message: `${option} ${text} isn't a time plog can read.`,
      why: "Times are ISO 8601 with a zone: 2026-12-16T11:05:00Z, or 2026-12-16T06:05:00-05:00.",
      tries: [example("2026-12-16T11:05:00Z")],
    });
  }
  const [, y, mo, d, h, mi, s = "00", frac = "", zone] = m;
  if (h === undefined) {
    throw new UsageError({
      message: `${option} ${text} is a date without a time.`,
      why: "plog doesn't guess the time of day or the zone; give both.",
      tries: [example(`${y}-${mo}-${d}T00:00:00Z`)],
    });
  }
  const clock = `${y}-${mo}-${d}T${h}:${mi}:${s}${frac}`;
  if (!zone) {
    // What it would be in UTC, and what it would be if it meant this machine's local time.
    const asLocal = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}`);
    throw new UsageError({
      message: `${option} ${text} has no zone.`,
      why: "Whether it means UTC or local time is a guess that can shift the window by hours, so plog doesn't guess. Add Z for UTC, or the offset.",
      tries: [
        example(`${clock}Z`),
        ...(Number.isNaN(asLocal.getTime()) ? [] : [example(utc(asLocal))]),
      ],
    });
  }
  const z = zone.toUpperCase() === "Z" ? "Z" : zone.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
  const date = new Date(`${clock}${z}`);
  const sameDay = !Number.isNaN(date.getTime()) && Number(mo) >= 1 && Number(mo) <= 12;
  if (!sameDay || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59 || !validDay(y, mo, d)) {
    throw new UsageError({
      message: `${option} ${text} isn't a real time.`,
      tries: [example("2026-12-16T11:05:00Z")],
    });
  }
  return date;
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
  const hourAgo = utc(new Date(Math.floor((now.getTime() - HOUR_MS) / MINUTE_MS) * MINUTE_MS));
  const nowText = utc(new Date(Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS));
  if (since === undefined && from === undefined && to === undefined) {
    throw new UsageError({
      message: `${command} needs a time window.`,
      why: "plog never assumes one, so a result can't silently cover the wrong period.",
      tries: [`${base} --since 30m`, `${base} --from ${hourAgo} --to ${nowText}`],
    });
  }
  if (since !== undefined && (from !== undefined || to !== undefined)) {
    throw new UsageError({
      message: "give --since, or --from with --to, not both.",
      why: "Two windows can't both be searched; plog won't pick one for you.",
      tries: [
        `${base} --since ${since}`,
        `${base} --from ${from ?? hourAgo} --to ${to ?? nowText}`,
      ],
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
      tries: [`${base} --from ${from ?? hourAgo} --to ${to ?? nowText}`, `${base} --since 1h`],
    });
  }
  const f = parseTime(from, "--from", (v) => `${base} --from ${v} --to ${to}`);
  const t = parseTime(to, "--to", (v) => `${base} --from ${from} --to ${v}`);
  if (f.getTime() >= t.getTime()) {
    throw new UsageError({
      message: `--from ${from} isn't before --to ${to}.`,
      tries: [`${base} --from ${utc(t)} --to ${utc(f)}`],
    });
  }
  if (t.getTime() > now.getTime() + SKEW_MS) {
    throw new UsageError({
      message: `--to ${to} is in the future (now is ${utc(now)}).`,
      why: "Logs that don't exist yet can't be searched; for a window ending now, use --since.",
      tries: [`${base} --from ${from} --to ${nowText}`],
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
