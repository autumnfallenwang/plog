import { join } from "node:path";
import { describeEvent, timeOf } from "../core/events";
import type { ExitCode } from "../core/exit";
import { levelFilter } from "../core/filters";
import {
  bump,
  clock,
  type Facts,
  type Finding,
  findings,
  patternText,
  ranked,
  readLogins,
  type See,
  type TimelineItem,
  timelineOf,
} from "../core/incident";
import { printCompact } from "../core/io";
import type { LogEvent } from "../core/logapi";
import { maskText } from "../core/mask";
import { Miner, normalise, RecordReader } from "../core/patterns";
import { durationText } from "../core/stats";
import { HOUR_MS, MINUTE_MS, parseDuration, RETENTION_MS, utc, type Window } from "../core/time";
import type { RunContext } from "../help/spec";
import { findChanges } from "./changes-actions";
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
import { shown, writeTextFile } from "./log-run";
import { short } from "./stats-actions";

/** plog incident: one report of what happened in a window and just before it (ADR 0025). */

interface IncidentOptions extends InputOptions {
  before?: string;
  top?: string;
  mask?: boolean;
  strict?: boolean;
}

const EXAMPLE = {
  tenant: "plog incident dev --from 2026-12-16T11:00:00Z --to 2026-12-16T12:00:00Z",
  saved: "plog incident --in plog-out/outage",
};
const SOURCES = [
  "am-authentication",
  "am-core",
  "idm-core",
  "idm-access",
  "am-config",
  "idm-config",
  "environment-access",
];
/** Enough to see every pattern of an hour gone wrong; the summary says when it was reached. */
const MAX_ERRORS = 20_000;

export async function runIncident(ctx: RunContext): Promise<ExitCode> {
  const { io } = ctx;
  const o = ctx.opts as IncidentOptions;
  const conn = ctx.args[0];
  if (conn === undefined && o.in === undefined) await openInput(ctx, conn, o, EXAMPLE);
  const asked = readOptions(ctx, conn, o, { sources: SOURCES });
  const before =
    o.before === undefined
      ? 2 * HOUR_MS
      : parseDuration(o.before, "--before", `${EXAMPLE.tenant} --before 6h`);
  const top =
    o.top === undefined ? 20 : wholeNumber(o.top, "--top", "lines", `${EXAMPLE.tenant} --top 40`);
  const input = await openInput(ctx, conn, o, EXAMPLE);
  const maxEvents = asked.maxEvents ?? MAX_ERRORS;

  // A whole file has no time before its window: everything in it is the window.
  const window = asked.window;
  const context: Window | undefined = window && {
    from: new Date(
      Math.max(
        window.from.getTime() - before,
        input.conn === null ? 0 : io.now().getTime() - RETENTION_MS,
      ),
    ),
    to: window.to,
  };

  const logins: LogEvent[] = [];
  const five: LogEvent[] = [];
  const read = (source: string, filter: string, file: string, into: LogEvent[], w = context) =>
    input.read({ sources: [source], window: w, filter, maxEvents, file }, (e) => void into.push(e));
  // Error messages are read apart for the window and the time before it: on a noisy tenant the
  // cap would otherwise be used up before the window begins (live).
  const errors = levelFilter("error") as string;
  const parts = [
    { source: "am-core", name: "am-errors", said: "AM" },
    { source: "idm-core", name: "idm-errors", said: "IDM" },
  ].map((p) => ({ ...p, window: [] as LogEvent[], before: [] as LogEvent[] }));
  const earlier = context && window && context.from < window.from;
  const messages = Promise.all(
    parts.map(async (p) => ({
      ...p,
      read: await read(p.source, errors, `${p.name}.jsonl`, p.window, window),
      ...(earlier
        ? {
            baseline: await read(p.source, errors, `${p.name}-before.jsonl`, p.before, {
              from: context.from,
              to: window.from,
            }),
          }
        : {}),
    })),
  );
  const [a, b, changed, said] = await Promise.all([
    read(
      "am-authentication",
      '/payload/eventName eq "AM-TREE-LOGIN-COMPLETED"',
      "logins.jsonl",
      logins,
    ),
    read("idm-access", '/payload/response/statusCode sw "5"', "idm-5xx.jsonl", five),
    findChanges(io, input, { window: context, maxEvents }, true, "changes.jsonl"),
    messages,
  ]);
  const reads = [
    a,
    b,
    changed.result,
    ...said.flatMap((p) => (p.baseline ? [p.baseline, p.read] : [p.read])),
  ];

  const times = [...logins, ...five, ...parts.flatMap((p) => p.window)]
    .map(timeOf)
    .filter((t) => !Number.isNaN(t));
  const covered = {
    from: times.reduce((x, y) => Math.min(x, y), Number.POSITIVE_INFINITY),
    to: times.reduce((x, y) => Math.max(x, y), Number.NEGATIVE_INFINITY),
  };
  const now = io.now().getTime();
  const from = window?.from.getTime() ?? (times.length ? covered.from : now);
  const to = window?.to.getTime() ?? (times.length ? covered.to + 1 : now);
  const start = context?.from.getTime() ?? from;

  const miner = new Miner();
  for (const p of parts) {
    for (const [phase, list] of [
      ["baseline", p.before],
      ["window", p.window],
    ] as const) {
      const reader = new RecordReader();
      for (const e of list) for (const m of reader.push(e)) miner.add(m, phase);
      for (const m of reader.flush()) miner.add(m, phase);
    }
  }
  const failures = { window: new Map<string, number>(), before: 0 };
  for (const e of five) {
    if (timeOf(e) < from) failures.before++;
    else bump(failures.window, normalise(describeEvent(e)));
  }
  const facts: Facts = {
    from,
    to,
    context: start,
    logins: readLogins(logins, { context: start, from, to }),
    changes: changed.all,
    restarts: changed.restarted,
    patterns: miner.ranked(),
    failures,
    partly: said
      .filter((p) => p.read.truncated)
      .map((p) => ({ who: p.said, upTo: Date.parse(p.read.covered?.last ?? "") })),
  };

  const tidy = (s: string) => (o.mask === false ? s : maskText(s));
  const see: See = (what, f, t) => {
    if (input.conn === null) return undefined;
    const at = (ms: number) => short(new Date(Math.floor(Math.min(ms, now) / 1000) * 1000));
    const span = `--from ${at(f)} --to ${at(t)}`;
    if (what === "stats") return `plog stats ${input.conn} --preset logins ${span}`;
    if (what === "changes") return `plog changes ${input.conn} ${span}`;
    return `plog patterns ${input.conn} -c am-core,idm-core --level error ${span} --baseline ${durationText(Math.max(MINUTE_MS, before))}`;
  };
  const found = findings(facts, see).map((f) => ({ ...f, finding: tidy(f.finding) }));
  const timeline = timelineOf(facts).map((i) => ({ ...i, text: tidy(i.text) }));
  const result = together(reads, input, window);
  const report = join(input.dir, "report.md");
  writeTextFile(io, report, markdown(facts, found, timeline, { input, result, tidy }));

  const lines = timeline.map((i) => `${clock(i.at)}  ${i.text}`);
  printCompact(io, {
    ...inputSummary(ctx, input, { ...asked, filter: undefined }, o, result),
    before: context ? { from: utc(context.from), to: utc(new Date(from)) } : null,
    findings: found,
    logins: {
      window: Object.fromEntries(ranked(facts.logins.window)),
      before: Object.fromEntries(ranked(facts.logins.before)),
    },
    outages: facts.logins.outages.slice(0, 10).map((x) => ({
      from: utc(new Date(x.from)),
      to: x.recovered ? utc(new Date(x.to)) : null,
      failed: x.failed,
    })),
    changes: facts.changes.filter((x) => timeOf({ timestamp: x.at } as LogEvent) >= start).length,
    error_patterns: {
      all: facts.patterns.length,
      new: facts.patterns.filter((p) => p.baseline === 0).length,
    },
    timeline: shorten(lines, top),
    files: {
      report: shown(io, report),
      events: [...new Set([...reads.map((r) => r.file), ...changed.files])],
    },
  });
  return finish(result, o.strict);
}

/** The first and the last lines, since both ends of an incident matter; says what is between. */
function shorten(lines: readonly string[], top: number): string[] {
  if (lines.length <= top) return [...lines];
  const head = Math.ceil(top / 2);
  const tail = top - head;
  return [
    ...lines.slice(0, head),
    `… ${lines.length - top} more in report.md`,
    ...(tail ? lines.slice(-tail) : []),
  ];
}

function together(
  reads: readonly ReadResult[],
  input: Input,
  window: Window | undefined,
): ReadResult {
  const seen = new Set<string>();
  const warnings = reads
    .flatMap((r) => r.warnings)
    .filter((w) => {
      const k = `${w.code} ${w.message}`;
      return seen.has(k) ? false : seen.add(k);
    });
  const first = reads.flatMap((r) => (r.covered ? [r.covered.first] : [])).sort()[0];
  const last = reads
    .flatMap((r) => (r.covered ? [r.covered.last] : []))
    .sort()
    .at(-1);
  const short_ = reads.filter((r) => r.truncated);
  return {
    window: window ?? null,
    events: reads.reduce((n, r) => n + r.events, 0),
    joined: reads.reduce((n, r) => n + r.joined, 0),
    pages: reads.reduce((n, r) => n + r.pages, 0),
    covered: first && last ? { first, last } : null,
    truncated: short_.length > 0,
    reason: short_.length
      ? short_.map((r) => `${r.file.split(/[\\/]/).at(-1)}: ${r.reason}`).join("; ")
      : undefined,
    warnings,
    file: input.dir,
    failure: reads.find((r) => r.failure)?.failure,
  };
}

function markdown(
  f: Facts,
  found: readonly Finding[],
  timeline: readonly TimelineItem[],
  o: { input: Input; result: ReadResult; tidy: (s: string) => string },
): string {
  const cell = (s: string) => o.tidy(s).replaceAll("|", "\\|").replaceAll("\n", " ");
  const out: string[] = [];
  const at = (ms: number) => utc(new Date(ms));
  out.push(
    `# Incident report: ${o.input.conn ?? o.input.saved}`,
    "",
    `- **Window:** ${at(f.from)} to ${at(f.to)} (UTC, like every time below)`,
    ...(f.context < f.from ? [`- **Compared with:** ${at(f.context)} to ${at(f.from)}`] : []),
    `- **Read:** ${o.result.events.toLocaleString("en-US")} events (logins, errors, IDM 5xx answers, changes)`,
    ...(o.result.truncated ? [`- **Not complete:** ${o.result.reason}`] : []),
    ...o.result.warnings.map((w) => `- **Note:** ${w.message}`),
    "",
    "Facts from the logs, in the order they happened. That one thing came before another doesn't mean it caused it.",
    "",
    "## Findings",
    "",
    ...found.flatMap((x) => [`- ${x.finding}`, ...(x.see ? [`  - \`${x.see}\``] : [])]),
    "",
    "## Timeline",
    "",
  );
  const MAX = 200;
  if (timeline.length === 0) out.push("Nothing to show.");
  else out.push("| Time | What |", "|---|---|");
  for (const i of timeline.slice(0, MAX)) out.push(`| ${clock(i.at)} | ${cell(i.text)} |`);
  if (timeline.length > MAX) out.push("", `${timeline.length - MAX} more aren't shown.`);

  out.push("", "## Logins", "");
  const { window, before, outages } = f.logins;
  const results = [...new Set([...window.keys(), ...before.keys()])];
  if (results.length === 0) out.push("No journey was completed.");
  else {
    out.push("| Result | In the window | Before it |", "|---|---|---|");
    for (const r of results)
      out.push(`| ${cell(r)} | ${window.get(r) ?? 0} | ${before.get(r) ?? 0} |`);
  }
  for (const x of outages) {
    out.push(
      "",
      `**${clock(x.from)} to ${x.recovered ? clock(x.to) : "the end of the window"}** (${durationText(x.to - x.from)}): ${x.failed} failed, none succeeded.`,
      ...x.journeys.slice(0, 5).map(([k, n]) => `- ${n}× ${cell(k)}`),
    );
  }

  out.push("", "## Error patterns", "");
  if (f.patterns.length === 0) out.push("No error messages from AM or IDM.");
  else {
    out.push("| Count | Before | First | Last | Message |", "|---|---|---|---|---|");
    const order = [...f.patterns].sort(
      (a, b) => Number(a.baseline > 0) - Number(b.baseline > 0) || b.count - a.count,
    );
    for (const p of order.slice(0, 40)) {
      out.push(
        `| ${p.count} | ${p.baseline || "**new**"} | ${clock(Date.parse(p.first))} | ${clock(Date.parse(p.last))} | ${cell(patternText(p))} |`,
      );
    }
    if (order.length > 40) out.push("", `${order.length - 40} more aren't shown.`);
  }
  if (f.failures.window.size) {
    out.push("", "## IDM 5xx answers", "");
    for (const [k, n] of ranked(f.failures.window).slice(0, 20)) out.push(`- ${n}× ${cell(k)}`);
  }
  return `${out.join("\n")}\n`;
}
