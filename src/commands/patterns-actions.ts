import { join } from "node:path";
import { type ExitCode, UsageError } from "../core/exit";
import { printCompact } from "../core/io";
import { maskText } from "../core/mask";
import {
  causeOf,
  loggerMatcher,
  Miner,
  type Pattern,
  RecordReader,
  templateOf,
} from "../core/patterns";
import { savedEvents, savedFiles } from "../core/saved";
import { joinSplit } from "../core/split";
import { parseDuration, RETENTION_MS, utc, type Window } from "../core/time";
import type { RunContext } from "../help/spec";
import { BASELINE_EVENTS, type Warning, wholeNumber } from "./fetch";
import { finish, type InputOptions, inputSummary, openInput, readOptions } from "./input";
import { resolvePath, shown, word, writeJsonFile } from "./log-run";

/** plog patterns: messages reduced to templates, counted, and compared with a baseline (ADR 0023). */

interface PatternsOptions extends InputOptions {
  baseline?: string;
  excludeLogger?: string;
  top?: string;
  mask?: boolean;
  strict?: boolean;
}

const EXAMPLE = {
  tenant: "plog patterns dev -c am-core --level error --since 1h",
  saved: "plog patterns --in events.jsonl --level error",
};

export async function runPatterns(ctx: RunContext): Promise<ExitCode> {
  const { io } = ctx;
  const o = ctx.opts as PatternsOptions;
  const conn = ctx.args[0];
  if (conn === undefined && o.in === undefined) await openInput(ctx, conn, o, EXAMPLE);
  const asked = readOptions(ctx, conn, o);
  const top =
    o.top === undefined
      ? 10
      : wholeNumber(o.top, "--top", "patterns", `${EXAMPLE.tenant} --top 20`);
  const excluded = o.excludeLogger === undefined ? undefined : loggerMatcher(o.excludeLogger);
  const baseline = o.baseline === undefined ? undefined : baselineOf(ctx, o, asked.window);

  const input = await openInput(ctx, conn, o, EXAMPLE);
  const miner = new Miner();
  let messages = 0;
  let leftOut = 0;
  const collect = (phase: "window" | "baseline") => {
    const reader = new RecordReader();
    const take = (records: ReturnType<RecordReader["push"]>) => {
      for (const r of records) {
        if (excluded?.(r.logger)) {
          if (phase === "window") leftOut++;
          continue;
        }
        if (phase === "window") messages++;
        else baselineMessages++;
        miner.add(r, phase);
      }
    };
    return {
      event: (e: Parameters<RecordReader["push"]>[0]) => take(reader.push(e)),
      end: () => take(reader.flush()),
    };
  };
  let baselineMessages = 0;
  const query = { ...asked, txid: o.txid, query: o.query };

  // The baseline first, so a pattern's first message in the window can be called new.
  let baselineRead:
    | { from?: string; to?: string; file: string; truncated: boolean; sampled?: boolean }
    | undefined;
  const caveats: Warning[] = [];
  if (baseline) {
    const c = collect("baseline");
    if (baseline.files) {
      for (const { event } of joinSplit(savedEvents(baseline.files, { bad: 0 }))) c.event(event);
      baselineRead = { file: baseline.shown, truncated: false };
    } else {
      const window = baseline.window as Window;
      const spread = asked.maxEvents ?? BASELINE_EVENTS;
      const r = await input.read({ ...query, window, spread, file: "baseline.jsonl" }, c.event);
      if (r.sampled) caveats.push(sampledWarning(r.events, o.baseline as string));
      baselineRead = {
        from: utc(window.from),
        to: utc(window.to),
        file: r.file,
        truncated: r.truncated,
        ...(r.sampled ? { sampled: true } : {}),
      };
    }
    c.end();
  }
  const c = collect("window");
  const read = await input.read({ ...query, file: "events.jsonl" }, c.event);
  c.end();

  const ranked = miner.ranked();
  const fresh = baseline ? ranked.filter((p) => p.baseline === 0) : [];
  const tidy = (s: string) => (o.mask === false ? s : maskText(s));
  const describe = (p: Pattern) => {
    const cause = causeOf(p);
    return {
      count: p.count,
      ...(baseline ? { baseline: p.baseline, ...(p.baseline === 0 ? { new: true } : {}) } : {}),
      source: p.source,
      ...(p.level ? { level: p.level } : {}),
      ...(p.logger ? { logger: p.logger } : {}),
      template: clip(tidy(templateOf(p))),
      ...(cause ? { cause: clip(tidy(cause)) } : {}),
      first: p.first,
      last: p.last,
      ...(p.txid ? { txid: p.txid } : {}),
    };
  };
  const patternsFile = join(input.dir, "patterns.json");
  writeJsonFile(io, patternsFile, { patterns: ranked.map(describe) });

  // New patterns matter more than frequent ones, so those the top list leaves out are named too.
  const shownPatterns = ranked.slice(0, top);
  const rare = fresh.filter((p) => !shownPatterns.includes(p));
  const gone = baseline
    ? miner.all.filter((p) => p.count === 0 && p.baseline > 0).length
    : undefined;
  const lead = fresh.find((p) => p.txid) ?? ranked.find((p) => p.txid);
  const inTop = shownPatterns.reduce((n, p) => n + p.count, 0);
  printCompact(io, {
    ...inputSummary(ctx, input, asked, o, {
      ...read,
      warnings: [...read.warnings, ...caveats],
    }),
    messages,
    ...(excluded ? { left_out: leftOut } : {}),
    patterns: ranked.length,
    ...(miner.overflow > 0 ? { not_grouped: miner.overflow } : {}),
    ...(baselineRead
      ? {
          vs_baseline: {
            ...baselineRead,
            messages: baselineMessages,
            new: fresh.length,
            gone,
          },
        }
      : {}),
    top_covers: messages === 0 ? "0%" : `${Math.round((100 * inTop) / messages)}%`,
    top: shownPatterns.map(describe),
    ...(rare.length ? { also_new: rare.slice(0, top).map(describe) } : {}),
    next: nextSteps(),
    files: { events: read.file, patterns: shown(io, patternsFile) },
  });
  return finish(read, o.strict);

  function nextSteps(): string[] {
    const next: string[] = [];
    if (input.conn !== null && lead?.txid && read.window) {
      const { from, to } = read.window;
      next.push(`plog trace ${input.conn} ${word(lead.txid)} --from ${utc(from)} --to ${utc(to)}`);
    }
    if (input.conn !== null && !baseline && ranked.length > 0 && read.window) {
      const source = asked.sources?.join(",");
      next.push(
        `plog patterns ${input.conn} -c ${source}${asked.level === "all" ? "" : ` --level ${asked.level}`} --from ${utc(read.window.from)} --to ${utc(read.window.to)} --baseline 1h`,
      );
    }
    return next;
  }
}

/** The baseline held more than plog reads for one (ADR 0029). */
function sampledWarning(events: number, span: string): Warning {
  return {
    code: "baseline_sampled",
    message: `the ${span.trim()} before the window hold too many events to read them all, so plog compared with ${events.toLocaleString("en-US")} spread over that time: a rare pattern marked new may have been there too, and the baseline counts are of that sample; a larger --max-events reads more, of the window as well`,
    events,
  };
}

const MAX_TEMPLATE = 300;
function clip(s: string): string {
  return s.length > MAX_TEMPLATE ? `${s.slice(0, MAX_TEMPLATE)}…` : s;
}

/** --baseline: a duration (the time just before the window), or a saved file. */
function baselineOf(
  ctx: RunContext,
  o: PatternsOptions,
  window: Window | undefined,
): { window?: Window; files?: string[]; shown: string } {
  const text = o.baseline as string;
  if (!/^\d+\s*[smhd]?$/i.test(text.trim())) {
    const path = resolvePath(ctx.io, text);
    return {
      files: savedFiles(path, text, `${EXAMPLE.saved} --baseline yesterday.jsonl`, "--baseline"),
      shown: shown(ctx.io, path),
    };
  }
  const ms = parseDuration(text, "--baseline", `${EXAMPLE.tenant} --baseline 1h`);
  if (!window) {
    throw new UsageError({
      message: `--baseline ${text} is the time just before the window, and this run has no window.`,
      why: "With --in and no --from/--to, plog reads the whole file, so nothing is left before it.",
      tries: [
        `plog patterns --in ${word(o.in ?? "events.jsonl")} --from 2026-12-16T11:00:00Z --to 2026-12-16T12:00:00Z --baseline ${text}`,
        `plog patterns --in ${word(o.in ?? "events.jsonl")} --baseline earlier.jsonl`,
      ],
    });
  }
  const from = new Date(window.from.getTime() - ms);
  if (o.in === undefined && from.getTime() < ctx.io.now().getTime() - RETENTION_MS) {
    throw new UsageError({
      message: `--baseline ${text} starts before the 30 days the tenant keeps logs.`,
      why: "Patterns would look new only because there is nothing to compare them with.",
      tries: [`${EXAMPLE.tenant} --baseline 1h`],
    });
  }
  return { window: { from, to: window.from }, shown: text };
}
