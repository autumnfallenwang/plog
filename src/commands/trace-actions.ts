import { join } from "node:path";
import { failedQuietly, serverError, timeOf, valuesAt } from "../core/events";
import { type ExitCode, UsageError } from "../core/exit";
import { printCompact } from "../core/io";
import type { LogEvent } from "../core/logapi";
import { printer } from "../core/mask";
import { byWeight, causeOf, Miner, type Pattern, RecordReader, templateOf } from "../core/patterns";
import { MINUTE_MS } from "../core/time";
import { lineText, timeline, traceFacts, traceLine, transactionRoot } from "../core/trace";
import type { RunContext } from "../help/spec";
import { wholeNumber } from "./fetch";
import {
  finish,
  type InputOptions,
  inputSummary,
  openInput,
  readOptions,
  readTogether,
} from "./input";
import { shown, writeTextFile } from "./log-run";
import { short } from "./stats-actions";

/** plog trace: one transaction across AM and IDM, as a timeline (ADR 0024). */

interface TraceOptions extends InputOptions {
  exact?: boolean;
  top?: string;
  mask?: boolean;
  strict?: boolean;
}

/** Every AM and IDM source with JSON events; idm-core's lines are asked for on their own. */
export const TRACE_SOURCES = [
  "am-access",
  "am-activity",
  "am-authentication",
  "am-config",
  "am-core",
  "idm-access",
  "idm-activity",
  "idm-authentication",
  "idm-config",
  "idm-recon",
  "idm-sync",
];
const TEXT = "idm-core";
/** Problems on stdout; how many more there are is said. */
const PROBLEMS = 5;
const EXAMPLE = {
  tenant: "plog trace dev <txid> --since 2h",
  saved: "plog trace --in events.jsonl <txid>",
};

export async function runTrace(ctx: RunContext): Promise<ExitCode> {
  const { io } = ctx;
  const o = ctx.opts as TraceOptions;
  // With --in there is no profile, so the one argument is the id.
  const [conn, txid] =
    o.in !== undefined && ctx.args.length < 2
      ? [undefined, ctx.args[0]]
      : [ctx.args[0], ctx.args[1]];
  if (!txid?.trim()) {
    throw new UsageError({
      message: "trace needs a transaction id.",
      why: "It is the x-forgerock-transactionid header of a response, or txid in the output of plog patterns and stats.",
      tries: [EXAMPLE.tenant, EXAMPLE.saved],
    });
  }
  const root = o.exact ? txid.trim() : transactionRoot(txid);
  if (root.length < 8) {
    throw new UsageError({
      message: `${txid} is too short for a transaction id.`,
      why: "plog searches for the id anywhere in the field, so a short text would match other requests.",
    });
  }
  const top =
    o.top === undefined ? 40 : wholeNumber(o.top, "--top", "lines", `${EXAMPLE.tenant} --top 100`);
  const asked = readOptions(ctx, conn, o, { sources: [...TRACE_SOURCES, TEXT] });
  const input = await openInput(ctx, conn, o, EXAMPLE);

  const quoted = JSON.stringify(root);
  const all = asked.sources as string[];
  const json = all.filter((s) => s !== TEXT);
  const base = { window: asked.window, maxEvents: asked.maxEvents };
  const queries = [
    {
      ...base,
      sources: json,
      filter: `/payload/transactionId ${o.exact ? "eq" : "co"} ${quoted}`,
      file: "events.jsonl",
    },
    {
      ...base,
      sources: all.filter((s) => s === TEXT),
      filter: `/payload co ${quoted}`,
      file: "idm-core.jsonl",
    },
  ].filter((q) => q.sources.length > 0);
  const { events, result, files } = await readTogether(input, queries);

  const tidy = printer(o.mask);
  const lines = events.map(traceLine).map((l) => ({ ...l, text: tidy(l.text) }));
  const t = timeline(lines, top);
  const facts = traceFacts(events);
  const miner = new Miner();
  const reader = new RecordReader();
  const failures = new Miner();
  for (const e of events) {
    for (const r of reader.push(e)) (failedQuietly(e) ? failures : miner).add(r);
  }
  for (const r of reader.flush()) miner.add(r);
  const logged = miner
    .ranked()
    .filter((p) => /^(ERROR|SEVERE|FATAL|WARN|WARNING)$/.test(p.level ?? ""))
    .sort(byWeight);
  // The one message with an exception says more than the script warning logged nine times, and so
  // does a request answered with a 500, which the tenant logs at level INFO.
  const failed = failures.ranked().sort(byWeight);
  const thrown = (p: Pattern) => p.causes.size > 0;
  const bad = [
    ...[...failed, ...logged].filter(thrown).sort(byWeight),
    ...failed.filter((p) => !thrown(p)),
    ...logged.filter((p) => !thrown(p)),
  ];
  const file = join(input.dir, "timeline.txt");
  writeTextFile(io, file, lines.map((l) => `${lineText(l, 2000)}\n`).join(""));

  const by = new Map<string, number>();
  for (const e of events) by.set(e.source ?? "?", (by.get(e.source ?? "?") ?? 0) + 1);
  const firstAt = events.length ? timeOf(events[0] as LogEvent) : 0;
  const lastAt = events.length ? timeOf(events.at(-1) as LogEvent) : 0;
  printCompact(io, {
    ...inputSummary(
      ctx,
      input,
      { ...asked, filter: `transaction ${root}` },
      { ...o, txid },
      result,
    ),
    root,
    ids: facts.ids.length,
    by_source: Object.fromEntries([...by].sort((a, b) => b[1] - a[1])),
    milliseconds: lastAt - firstAt,
    journeys: facts.journeys.map((j) => ({
      ...j,
      ...(j.reason ? { reason: tidy(j.reason) } : {}),
    })),
    problems: bad.slice(0, PROBLEMS).map((p) => {
      const cause = causeOf(p);
      return {
        count: p.count,
        source: p.source,
        level: p.level,
        template: tidy(templateOf(p)).slice(0, 300),
        ...(cause ? { cause: tidy(cause).slice(0, 300) } : {}),
      };
    }),
    ...(bad.length > PROBLEMS ? { more_problems: bad.length - PROBLEMS } : {}),
    timeline: t.lines,
    ...(t.leftOut > 0 ? { left_out: `${t.leftOut} more lines like these in timeline.txt` } : {}),
    next: nextSteps(),
    files: {
      events: files,
      timeline: shown(io, file),
    },
  });
  return finish(result, o.strict);

  function nextSteps(): string[] {
    if (input.conn === null) return [];
    if (events.length === 0) {
      const wider = o.since ? "7d" : undefined;
      return wider ? [`plog trace ${input.conn} ${txid} --since ${wider}`] : [];
    }
    const from = short(new Date(Math.floor((firstAt - 30 * MINUTE_MS) / 1000) * 1000));
    const to = short(
      new Date(Math.min(Math.ceil((lastAt + 30 * MINUTE_MS) / 1000) * 1000, io.now().getTime())),
    );
    const next: string[] = [];
    const answer = events.find((e) => e.source === "idm-access" && serverError(e));
    if (answer) next.push(idmCoreSearch(input.conn, answer));
    if (logged.length) {
      next.push(
        `plog patterns ${input.conn} -c ${logged[0]?.source} --level warn --from ${from} --to ${to}`,
      );
    }
    if (bad.length || facts.journeys.some((j) => j.result === "FAILED")) {
      const day = short(new Date(Math.floor((firstAt - 24 * 60 * MINUTE_MS) / 1000) * 1000));
      next.push(`plog changes ${input.conn} --from ${day} --to ${to}`);
    }
    return next;
  }
}

/** A failed IDM request takes its time to fail; looking further back finds other requests' errors. */
const LOOK_BACK_MS = 10_000;

/**
 * The search for what IDM logged while a request failed. Its exceptions carry no transaction id,
 * and are lines of their own without a level, so --level wouldn't find them (ADR 0034).
 */
function idmCoreSearch(conn: string, answer: LogEvent): string {
  const at = timeOf(answer);
  const [elapsed] = valuesAt(answer.payload, ["response", "elapsedTime"]);
  const took = typeof elapsed === "number" ? Math.min(elapsed, LOOK_BACK_MS) : LOOK_BACK_MS;
  const second = (ms: number) => short(new Date(ms * 1000));
  const from = second(Math.floor((at - took) / 1000));
  const to = second(Math.ceil((at + 1000) / 1000));
  return `plog search ${conn} -c idm-core --from ${from} --to ${to} -q '/payload co "Exception" or /payload sw "SEVERE:"'`;
}
