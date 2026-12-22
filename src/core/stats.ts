import { DAY_MS, HOUR_MS, MINUTE_MS, SECOND_MS, utc } from "./time";

/**
 * Counting for plog stats (ADR 0023): events by time bucket and group, and what stands out. The
 * anomalies are plain rules that say what they saw; there is no score and no model.
 */

/** Bucket sizes plog picks from, so a window gives at most MAX_BUCKETS of them. */
const SIZES = [
  MINUTE_MS,
  5 * MINUTE_MS,
  10 * MINUTE_MS,
  30 * MINUTE_MS,
  HOUR_MS,
  3 * HOUR_MS,
  6 * HOUR_MS,
  12 * HOUR_MS,
  DAY_MS,
];
export const MAX_BUCKETS = 48;
export const NONE = "(none)";

export function chooseBucket(spanMs: number): number {
  return SIZES.find((s) => spanMs / s <= MAX_BUCKETS) ?? DAY_MS;
}

export function durationText(ms: number): string {
  if (ms >= DAY_MS && ms % DAY_MS === 0) return `${ms / DAY_MS}d`;
  const h = Math.floor(ms / HOUR_MS);
  const m = Math.floor((ms % HOUR_MS) / MINUTE_MS);
  const s = Math.round((ms % MINUTE_MS) / SECOND_MS);
  return `${h ? `${h}h` : ""}${m ? `${m}m` : ""}${(s && !h) || (!h && !m) ? `${s}s` : ""}`;
}

/** Counts per group in fine slots, folded into buckets at the end, when the span is known. */
export class Counter {
  readonly slots = new Map<number, Map<string, number>>();
  readonly totals = new Map<string, number>();
  undated = 0;
  first = Number.POSITIVE_INFINITY;
  last = Number.NEGATIVE_INFINITY;

  constructor(private readonly slotMs: number) {}

  add(time: number, group: string): void {
    this.totals.set(group, (this.totals.get(group) ?? 0) + 1);
    if (Number.isNaN(time)) {
      this.undated++;
      return;
    }
    if (time < this.first) this.first = time;
    if (time > this.last) this.last = time;
    const slot = Math.floor(time / this.slotMs) * this.slotMs;
    let counts = this.slots.get(slot);
    if (!counts) {
      counts = new Map();
      this.slots.set(slot, counts);
    }
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }

  /** Every bucket from the one holding `from` to the one holding `to`, empty ones included. */
  buckets(size: number, from: number, to: number): Bucket[] {
    const out: Bucket[] = [];
    const start = Math.floor(from / size) * size;
    for (let at = start; at < to; at += size) {
      out.push({ at, partial: at < from || at + size > to, counts: new Map(), total: 0 });
    }
    for (const [slot, counts] of this.slots) {
      const b = out[Math.floor((slot - start) / size)];
      if (!b) continue;
      for (const [g, n] of counts) {
        b.counts.set(g, (b.counts.get(g) ?? 0) + n);
        b.total += n;
      }
    }
    return out;
  }
}

export interface Bucket {
  at: number;
  /** The window starts or ends inside it, so its counts are low for that reason alone. */
  partial: boolean;
  counts: Map<string, number>;
  total: number;
}

export interface Anomaly {
  kind: "no_good_result" | "spike" | "silence";
  from: string;
  to: string;
  message: string;
}

export function median(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

const MIN_BUCKETS = 6;
const MIN_SPIKE = 10;
const MIN_STRETCH_MS = 10 * MINUTE_MS;
const MIN_BAD = 3;
const MAX_BY_CHANCE = 0.2;

/** The value nine tenths of the numbers stay under. */
function high(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(0.9 * (s.length - 1))] ?? 0;
}

/** A bucket far above what its group usually has, or without events where there usually are some. */
export function bucketAnomalies(
  buckets: readonly Bucket[],
  groups: readonly string[],
  size: number,
): Anomaly[] {
  const whole = buckets.filter((b) => !b.partial);
  if (whole.length < MIN_BUCKETS) return [];
  const out: Anomaly[] = [];
  const span = (from: number, to: number) => ({ from: utc(new Date(from)), to: utc(new Date(to)) });
  for (const g of groups) {
    const series = whole.map((b) => b.counts.get(g) ?? 0);
    const usual = median(series);
    // Traffic that comes in bursts has a low median and many high buckets: none of them stands out,
    // so a spike must also be well above the busiest tenth of the others.
    for (const [i, n] of series.entries()) {
      const b = whole[i] as Bucket;
      if (n < Math.max(MIN_SPIKE, 4 * usual)) continue;
      if (n < 3 * high(series.filter((_, j) => j !== i))) continue;
      out.push({
        kind: "spike",
        ...span(b.at, b.at + size),
        message: `${g}: ${n} in ${durationText(size)}, usually ${Math.round(usual * 10) / 10}`,
      });
    }
  }
  const totals = whole.map((b) => b.total);
  const usual = median(totals);
  if (usual >= 5) {
    let from: number | undefined;
    for (const b of [...whole, undefined]) {
      if (b && b.total === 0) from ??= b.at;
      else if (from !== undefined) {
        const to = b ? b.at : (whole.at(-1) as Bucket).at + size;
        out.push({
          kind: "silence",
          ...span(from, to),
          message: `no events for ${durationText(to - from)}, usually ${Math.round(usual)} in ${durationText(size)}`,
        });
        from = undefined;
      }
    }
  }
  return out;
}

/**
 * Stretches without one good result while bad ones kept coming: the outage a count per hour can
 * hide. The window's edges close a stretch, so an outage still going on at the end shows. Where
 * failures are common, a few in a row mean nothing, so a stretch must hold more of them than the
 * window's own success rate would give by chance.
 */
export function goodGaps(
  good: readonly number[],
  bad: readonly number[],
  name: string,
  from: number,
  to: number,
): Anomaly[] {
  const g = [...good].sort((a, b) => a - b);
  const b = [...bad].sort((x, y) => x - y);
  /**
   * How many runs of `n` bad results in a row this many results would hold by chance, at the rate
   * of failures outside the run (an outage mustn't make itself look usual).
   */
  const expected = (n: number) =>
    g.length * ((b.length - n) / Math.max(1, g.length + b.length - n)) ** n;
  const out: Anomaly[] = [];
  const edges = [from, ...g, to];
  let j = 0;
  for (let i = 1; i < edges.length; i++) {
    const a = edges[i - 1] as number;
    const z = edges[i] as number;
    while (j < b.length && (b[j] as number) < a) j++;
    let k = j;
    while (k < b.length && (b[k] as number) < z) k++;
    if (k - j >= MIN_BAD && z - a >= MIN_STRETCH_MS && expected(k - j) < MAX_BY_CHANCE) {
      const open = i === edges.length - 1 ? ", still so at the end of the window" : "";
      out.push({
        kind: "no_good_result",
        from: utc(new Date(a)),
        to: utc(new Date(z)),
        message: `no ${name} for ${durationText(z - a)} while ${k - j} others came${open}`,
      });
    }
    j = k;
  }
  return out;
}
