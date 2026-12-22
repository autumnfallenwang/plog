import { join } from "node:path";
import { openHome } from "../core/config";
import { fieldText, timeOf } from "../core/events";
import { type ExitCode, UsageError } from "../core/exit";
import { printCompact } from "../core/io";
import { maskText } from "../core/mask";
import { findPreset, loadPresets, type Preset } from "../core/presets";
import {
  type Anomaly,
  bucketAnomalies,
  Counter,
  chooseBucket,
  durationText,
  goodGaps,
  MAX_BUCKETS,
  NONE,
} from "../core/stats";
import { MINUTE_MS, parseDuration, utc } from "../core/time";
import type { RunContext } from "../help/spec";
import { wholeNumber } from "./fetch";
import {
  finish,
  type Input,
  type InputOptions,
  inputSummary,
  openInput,
  type ReadResult,
  readOptions,
} from "./input";
import { shown, word, writeJsonFile } from "./log-run";

/** plog stats: count events by time bucket and fields, and say what stands out (ADR 0023). */

interface StatsOptions extends InputOptions {
  preset?: string;
  by?: string;
  group?: string;
  top?: string;
  mask?: boolean;
  strict?: boolean;
}

const EXAMPLE = {
  tenant: "plog stats dev --preset logins --since 24h",
  saved: "plog stats --in events.jsonl --group level",
};
/** Values that mean "it worked", in AM and IDM audit events. */
const GOOD = ["SUCCESSFUL", "SUCCESS"];
const OTHER = "(other)";

export async function runStats(ctx: RunContext): Promise<ExitCode> {
  const { io } = ctx;
  const o = ctx.opts as StatsOptions;
  const conn = ctx.args[0];
  const who = conn ?? (o.in ? `--in ${word(o.in)}` : "<conn>");
  let preset: Preset | undefined;
  if (o.preset !== undefined) {
    preset = findPreset(
      loadPresets(openHome(ctx.shared, io)),
      o.preset,
      (n) => `plog stats ${who} --preset ${n}${o.in ? "" : " --since 24h"}`,
    );
  }
  if (conn === undefined && o.in === undefined) await openInput(ctx, conn, o, EXAMPLE);
  const asked = readOptions(ctx, conn, o, preset ?? {});
  const group = (o.group ?? preset?.group.join(",") ?? "source")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (group.length === 0) {
    throw new UsageError({
      message: `--group ${JSON.stringify(o.group)} names no field.`,
      tries: [`plog stats ${who} --group level`],
    });
  }
  const top =
    o.top === undefined ? 10 : wholeNumber(o.top, "--top", "groups", `${EXAMPLE.tenant} --top 20`);
  const by =
    o.by === undefined ? undefined : parseDuration(o.by, "--by", `${EXAMPLE.tenant} --by 1h`);

  const input = await openInput(ctx, conn, o, EXAMPLE);
  const counter = new Counter(by ?? MINUTE_MS);
  // Times by the first field's value, so a stretch without a good result can be found.
  const times = new Map<string, number[]>();
  const read = await input.read(
    { ...asked, txid: o.txid, query: o.query, file: "events.jsonl" },
    (e) => {
      const values = group.map((g) => fieldText(e, g) ?? NONE);
      const t = timeOf(e);
      counter.add(t, values.join(" | "));
      const first = values[0] as string;
      let list = times.get(first);
      if (!list && times.size < 1000) {
        list = [];
        times.set(first, list);
      }
      if (!Number.isNaN(t)) list?.push(t);
    },
  );

  // A window asked for is counted whole; otherwise, and when it stopped early, what was covered.
  const seen = counter.first <= counter.last;
  const from = read.window ? read.window.from.getTime() : seen ? counter.first : 0;
  const to =
    read.window && !read.truncated ? read.window.to.getTime() : seen ? counter.last + 1 : from;
  const size = by ?? chooseBucket(to - from);
  if ((to - from) / size > 100_000) {
    throw new UsageError({
      message: `--by ${o.by} makes over 100,000 buckets for this window.`,
      tries: [`plog stats ${who} … --by ${durationText(chooseBucket(to - from))}`],
    });
  }
  const buckets = to > from ? counter.buckets(size, from, to) : [];
  const ranked = [...counter.totals].sort((a, b) => b[1] - a[1]);
  const kept = ranked.slice(0, top).map(([g]) => g);
  const goodName = preset?.good ?? GOOD.find((g) => times.has(g));
  const anomalies: Anomaly[] = [];
  if (goodName) {
    const bad = [...times].filter(([v]) => v !== goodName).flatMap(([, ts]) => ts);
    anomalies.push(...goodGaps(times.get(goodName) ?? [], bad, goodName, from, to));
  }
  anomalies.push(...bucketAnomalies(buckets, kept, size));
  anomalies.sort((a, b) => a.from.localeCompare(b.from));

  const tidy = (s: string) => (o.mask === false ? s : maskText(s));
  const at = (ms: number) => utc(new Date(ms)).replace(/:00Z$/, "Z");
  const row = (counts: Map<string, number>, only?: readonly string[]) => {
    const out: Record<string, number> = {};
    let other = 0;
    for (const [g, n] of [...counts].sort((a, b) => b[1] - a[1])) {
      if (!only || only.includes(g)) out[tidy(g)] = (out[tidy(g)] ?? 0) + n;
      else other += n;
    }
    if (other > 0) out[OTHER] = other;
    return out;
  };
  const statsFile = join(input.dir, "stats.json");
  writeJsonFile(io, statsFile, {
    group,
    by: durationText(size),
    groups: ranked.map(([g, n]) => ({ value: tidy(g), count: n })),
    buckets: buckets.map((b) => ({
      from: utc(new Date(b.at)),
      ...(b.partial ? { partial: true } : {}),
      total: b.total,
      counts: row(b.counts),
    })),
    anomalies: anomalies.map((a) => ({ ...a, message: tidy(a.message) })),
  });

  const last = buckets.slice(-MAX_BUCKETS);
  const MAX_ANOMALIES = 10;
  printCompact(io, {
    ...inputSummary(ctx, input, asked, o, read),
    ...(preset ? { preset: preset.name } : {}),
    group,
    by: durationText(size),
    groups: row(new Map(ranked), kept),
    buckets: Object.fromEntries(last.map((b) => [at(b.at), row(b.counts, kept)])),
    ...(buckets.length > last.length
      ? { earlier_buckets: `${buckets.length - last.length} more in stats.json` }
      : {}),
    anomalies: anomalies.slice(0, MAX_ANOMALIES).map((a) => ({ ...a, message: tidy(a.message) })),
    ...(anomalies.length > MAX_ANOMALIES
      ? { more_anomalies: `${anomalies.length - MAX_ANOMALIES} more in stats.json` }
      : {}),
    ...(counter.undated > 0 ? { undated: counter.undated } : {}),
    next: nextSteps(input, anomalies, read, preset),
    files: { events: read.file, stats: shown(io, statsFile) },
  });
  return finish(read, o.strict);
}

/** Around the first thing that stands out, or the whole window: what to look at next. */
function nextSteps(
  input: Input,
  anomalies: readonly Anomaly[],
  read: ReadResult,
  preset?: Preset,
): string[] {
  if (input.conn === null || read.events === 0) return [];
  const a = anomalies[0];
  if (!a) return [];
  const pad = 5 * MINUTE_MS;
  const from = new Date(Math.floor((Date.parse(a.from) - pad) / 1000) * 1000);
  const until = Math.min(Date.parse(a.to), Date.parse(a.from) + 30 * MINUTE_MS);
  const window = `--from ${short(from)} --to ${short(new Date(until))}`;
  const sources = preset?.name === "idm-traffic" ? "idm-core" : "am-core";
  return [`plog patterns ${input.conn} -c ${sources} --level error ${window} --baseline 1h`];
}

export function short(d: Date): string {
  return utc(d).replace(/\.\d+Z$/, "Z");
}
