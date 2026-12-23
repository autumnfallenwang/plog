import { join } from "node:path";
import {
  attribute,
  CHANGES_FILTER,
  CHANGES_SOURCES,
  type ConfigChange,
  READY,
  type Restart,
  readChanges,
  restarts,
  sessionPeople,
} from "../core/changes";
import type { ExitCode } from "../core/exit";
import { type Io, printCompact } from "../core/io";
import type { LogEvent } from "../core/logapi";
import { printer } from "../core/mask";
import { type Names, resolveNames } from "../core/names";
import { MINUTE_MS, type Window } from "../core/time";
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
  readTogether,
} from "./input";
import { shown, writeJsonFile } from "./log-run";
import { short } from "./stats-actions";

/** plog changes: config, ESV and restart changes in a window: who, when, what (ADR 0024). */

interface ChangesOptions extends InputOptions {
  type?: string;
  object?: string;
  by?: string;
  restarts?: boolean;
  resolve?: boolean;
  top?: string;
  mask?: boolean;
  strict?: boolean;
}

const EXAMPLE = {
  tenant: "plog changes dev --since 24h",
  saved: "plog changes --in events.jsonl",
};
/** An admin session lasts at most this long, so its start is no further back. */
const SESSION_MS = 12 * 60 * MINUTE_MS;
const MAX_SESSIONS = 40;
const DIFF_LINES = 6;
const VALUE = 80;

export interface FoundChanges {
  all: ConfigChange[];
  restarted: Restart[];
  result: ReadResult;
  /** The files the events are in. */
  files: string[];
}

/** Every config, ESV and restart change of a window; for plog changes and plog incident. */
export async function findChanges(
  io: Io,
  input: Input,
  asked: { window?: Window; maxEvents?: number; mask?: boolean },
  withRestarts: boolean,
  file = "events.jsonl",
): Promise<FoundChanges> {
  const { window, maxEvents } = asked;
  const config = { sources: CHANGES_SOURCES, window, maxEvents, filter: CHANGES_FILTER, file };
  const ready = {
    sources: ["idm-core"],
    window,
    filter: `/payload eq "${READY}"`,
    file: "idm-ready.jsonl",
  };
  const queries = withRestarts ? [config, ready] : [config];
  const { events, result, files } = await readTogether(input, queries);
  const { changes: all, starts } = readChanges(events, asked.mask);
  // Journeys are saved as AM's internal user; the admin's session says who it was.
  const nameless = attribute(all, sessionPeople(events));
  const sessions = [...new Set(nameless.flatMap((c) => c.tracking))].slice(0, MAX_SESSIONS);
  if (sessions.length > 0 && !result.failure) {
    const from = new Date(Date.parse((nameless[0] as ConfigChange).at) - SESSION_MS);
    const to = new Date(Date.parse((nameless.at(-1) as ConfigChange).at) + MINUTE_MS);
    const made: LogEvent[] = [];
    const ids = sessions.map((s) => `/payload/trackingIds eq ${JSON.stringify(s)}`).join(" or ");
    await input.read(
      {
        sources: ["am-activity"],
        window: { from, to: to < io.now() ? to : io.now() },
        filter: `/payload/eventName eq "AM-SESSION-CREATED" and (${ids})`,
        file: "sessions.jsonl",
      },
      (e) => void made.push(e),
    );
    attribute(nameless, sessionPeople(made));
  }
  return { all, restarted: restarts(all, starts), result, files };
}

export async function runChanges(ctx: RunContext): Promise<ExitCode> {
  const { io } = ctx;
  const o = ctx.opts as ChangesOptions;
  const conn = ctx.args[0];
  if (conn === undefined && o.in === undefined) await openInput(ctx, conn, o, EXAMPLE);
  const top =
    o.top === undefined ? 20 : wholeNumber(o.top, "--top", "changes", `${EXAMPLE.tenant} --top 50`);
  const withRestarts = o.restarts !== false;
  const sources = [...CHANGES_SOURCES, ...(withRestarts ? ["idm-core"] : [])];
  const asked = readOptions(ctx, conn, o, { sources });
  const input = await openInput(ctx, conn, o, EXAMPLE);

  const { all, restarted, result, files } = await findChanges(
    io,
    input,
    { ...asked, mask: o.mask },
    withRestarts,
  );

  let names: Names | undefined;
  if (o.resolve && input.conn !== null && input.profile) {
    names = await resolveNames(
      io,
      input.conn,
      input.profile,
      {
        people: all.map((c) => c.by),
        scripts: all
          .filter((c) => c.type === "script")
          .map((c) => ({ id: c.object, realm: c.realm ?? "/alpha" })),
      },
      ctx.shared.verbose,
      input.stats,
    );
  }
  const nameOf = (id: string) => names?.names.get(id);
  const types = o.type
    ?.split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const has = (text: string | undefined, part: string) =>
    text?.toLowerCase().includes(part.toLowerCase()) ?? false;
  const wanted = all.filter(
    (c) =>
      (!types || types.includes(c.type.toLowerCase())) &&
      (o.object === undefined || has(c.object, o.object) || has(nameOf(c.object), o.object)) &&
      (o.by === undefined || has(c.by, o.by) || has(nameOf(c.by), o.by)),
  );

  const tidy = printer(o.mask);
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
  /** One change; short for stdout, whole for changes.json. */
  const describe = (c: ConfigChange, whole: boolean) => {
    const values = (whole ? c.changes : c.changes?.slice(0, DIFF_LINES))?.map((d) => {
      const v = (s: string) => clip(tidy(s), whole ? 4000 : VALUE);
      if (d.from === undefined) return `+ ${d.path}: ${v(d.to as string)}`;
      if (d.to === undefined) return `- ${d.path}: ${v(d.from)}`;
      return `~ ${d.path}: ${v(d.from)} → ${v(d.to)}`;
    });
    const more = (c.changes?.length ?? 0) - (values?.length ?? 0);
    const by = nameOf(c.by);
    const object = nameOf(c.object);
    return {
      at: c.at,
      by: tidy(by ?? c.by),
      ...(whole && c.recordedAs ? { recorded_as: tidy(c.recordedAs) } : {}),
      type: c.type,
      object: tidy(object ?? c.object),
      op: c.op,
      ...(c.realm ? { realm: c.realm } : {}),
      ...(c.fields ? { fields: c.fields.join(",") } : {}),
      ...(c.nodes
        ? {
            nodes: c.nodes.written,
            nodes_changed: whole ? c.nodes.changed : c.nodes.changed.slice(0, DIFF_LINES),
          }
        : {}),
      ...(values
        ? { diff: more > 0 ? [...values, `… ${more} more in changes.json`] : values }
        : {}),
      ...(c.flags.length ? { flags: c.flags.map(tidy) } : {}),
      ...(whole
        ? { by_id: tidy(c.by), object_id: tidy(c.object), source: c.source, txid: c.txid }
        : {}),
    };
  };
  const file = join(input.dir, "changes.json");
  writeJsonFile(io, file, {
    changes: wanted.map((c) => describe(c, true)),
    restarts: restarted.map((r) => ({ ...r, ...(r.by ? { by: tidy(r.by) } : {}) })),
  });

  const quiet = wanted.filter((c) => c.flags.some((f) => f.startsWith("no_change")));
  const loud = wanted.filter((c) => !quiet.includes(c) && c.type !== "restart");
  const tally = (f: (c: ConfigChange) => string) => {
    const by = new Map<string, number>();
    for (const c of wanted) by.set(f(c), (by.get(f(c)) ?? 0) + 1);
    return Object.fromEntries([...by].sort((a, b) => b[1] - a[1]).slice(0, 12));
  };
  const flagged = (name: string) =>
    wanted.filter((c) => c.flags.some((f) => f.startsWith(name))).length;
  const items = loud.slice(-top);
  printCompact(io, {
    ...inputSummary(ctx, input, { ...asked, filter: CHANGES_FILTER }, o, result),
    changes: wanted.length,
    ...(wanted.length < all.length ? { others: all.length - wanted.length } : {}),
    by_type: tally((c) => c.type),
    by_person: tally((c) => tidy(nameOf(c.by) ?? c.by)),
    flags: {
      no_change: quiet.length,
      full_replace: flagged("full_replace"),
      duplicate_entry: flagged("duplicate_entry"),
      failed: flagged("failed"),
    },
    ...(names?.problem || names?.unknown
      ? { unresolved: { ids: names.unknown, ...(names.problem ? { why: names.problem } : {}) } }
      : {}),
    ...(loud.length > items.length
      ? { earlier_items: `${loud.length - items.length} more in changes.json` }
      : {}),
    items: items.map((c) => describe(c, false)),
    ...(withRestarts
      ? {
          restarts: restarted.slice(-20).map((r) => ({
            ...(r.asked
              ? { asked: r.asked, by: tidy(nameOf(r.by ?? "") ?? r.by ?? "?") }
              : { asked: null }),
            idm_ready: r.idm_ready.join(", ") || null,
            am_started: r.am_started.join(", ") || null,
          })),
          ...(restarted.length > 20
            ? { earlier_restarts: `${restarted.length - 20} more in changes.json` }
            : {}),
        }
      : {}),
    next: nextSteps(),
    files: {
      events: files,
      changes: shown(io, file),
    },
  });
  return finish(result, o.strict);

  function nextSteps(): string[] {
    const last = loud.at(-1);
    if (input.conn === null || !last) return [];
    const t = Math.floor(Date.parse(last.at) / 1000) * 1000;
    const to = Math.min(t + 60 * MINUTE_MS, io.now().getTime());
    return [
      `plog stats ${input.conn} --preset logins --from ${short(new Date(t - 180 * MINUTE_MS))} --to ${short(new Date(to))}`,
      `plog patterns ${input.conn} -c am-core --level error --from ${short(new Date(t))} --to ${short(new Date(to))} --baseline 1h`,
    ];
  }
}
