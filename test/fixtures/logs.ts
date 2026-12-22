import { TEST_NOW } from "../helpers";

/**
 * The fake tenant's log endpoints (`/monitoring/logs`, `/monitoring/logs/tail`), answering as
 * the live tenant did in M4's live check (docs/progress.md, 2026-12-21): pages of up to 1,000
 * events oldest first with an opaque cookie; comma-joined sources; a 400 for an unknown source or
 * a window over 24 hours; an opaque 500 for a filter path without its leading /; eq and co
 * ignoring case, sw not; rate-limit headers on every answer. Events are made here, never recorded.
 */

export interface FakeEvent {
  timestamp: string;
  type: "application/json" | "text/plain";
  source: string;
  payload: unknown;
}

const NOW = Date.parse(TEST_NOW);

/** An ISO time `minutes` before the tests' clock. */
export function ago(minutes: number, seconds = 0): string {
  return new Date(NOW - minutes * 60_000 + seconds * 1000).toISOString();
}

/** An am-core debug event, as the live tenant shapes them (context, level, logger, message…). */
export function amCore(
  timestamp: string,
  level: string,
  logger = "org.example.am.Widget",
): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source: "am-core",
    payload: {
      context: "default",
      level,
      logger,
      mdc: { transactionId: "tx-0001" },
      message: `widget check ${level.toLowerCase()}`,
      thread: "pool-1",
      timestamp,
      transactionId: "tx-0001",
    },
  };
}

/** An am-access event: JSON with eventName, level INFO, transactionId. */
export function amAccess(timestamp: string, txid = "tx-0001"): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source: "am-access",
    payload: {
      _id: `id-${timestamp}`,
      eventName: "AM-ACCESS-OUTCOME",
      level: "INFO",
      realm: "/alpha",
      timestamp,
      transactionId: txid,
      response: { status: "SUCCESSFUL", elapsedTime: 12 },
    },
  };
}

/** environment-access: the level is /payload/severity, in lower case; source may be a sub-source. */
export function envAccess(timestamp: string, severity = "info", source = "esv-access"): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source,
    payload: { eventName: "ESV-ACCESS-OUTCOME", severity, timestamp, transactionId: "tx-0002" },
  };
}

/** idm-core: Java logging's two lines per record, each its own text event. */
export function idmCore(
  timestamp: string,
  level: string,
  message = "script finished",
): FakeEvent[] {
  return [
    {
      timestamp,
      type: "text/plain",
      source: "idm-core",
      payload: `[47] Dec 21, 2026 5:00:00.000 PM org.example.idm.Script run`,
    },
    { timestamp, type: "text/plain", source: "idm-core", payload: `${level}: ${message}` },
  ];
}

/** Half of a large JSON event the tenant stored as two text entries. */
export function fragment(timestamp: string, source = "am-access"): FakeEvent {
  return {
    timestamp,
    type: "text/plain",
    source,
    payload: `{"eventName":"AM-ACCESS-OUTCOME","huge":"aaaa`,
  };
}

/** n events, one every `stepSeconds`, oldest first, ending `endMinutesAgo` before the clock. */
export function series(
  n: number,
  make: (timestamp: string, i: number) => FakeEvent | FakeEvent[],
  endMinutesAgo = 10,
  stepSeconds = 1,
): FakeEvent[] {
  const out: FakeEvent[] = [];
  for (let i = 0; i < n; i++) {
    const t = new Date(
      NOW - endMinutesAgo * 60_000 - (n - 1 - i) * stepSeconds * 1000,
    ).toISOString();
    const e = make(t, i);
    out.push(...(Array.isArray(e) ? e : [e]));
  }
  return out;
}

// ---- a small _queryFilter evaluator, enough for what plog sends and tests type -----------------

type Pred = (e: FakeEvent) => boolean;

/** Thrown for a filter the tenant can't read: it answers 500. */
export class FilterError extends Error {}

export function compileFilter(filter: string): Pred {
  const tokens = filter.match(/"(?:[^"\\]|\\.)*"|\(|\)|!|[^\s()!]+/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];
  const expr = (): Pred => {
    let left = term();
    while (peek() === "or") {
      next();
      const a = left;
      const b = term();
      left = (e) => a(e) || b(e);
    }
    return left;
  };
  const term = (): Pred => {
    let left = factor();
    while (peek() === "and") {
      next();
      const a = left;
      const b = factor();
      left = (e) => a(e) && b(e);
    }
    return left;
  };
  const factor = (): Pred => {
    const t = next();
    if (t === "!") {
      const inner = factor();
      return (e) => !inner(e);
    }
    if (t === "(") {
      const inner = expr();
      if (next() !== ")") throw new FilterError("missing )");
      return inner;
    }
    if (t === "true") return () => true;
    if (t === "false") return () => false;
    if (!t?.startsWith("/")) throw new FilterError(`bad path ${t}`);
    const op = next();
    if (op === "pr") return (e) => values(e, t).length > 0;
    if (!["eq", "co", "sw"].includes(op ?? "")) throw new FilterError(`op ${op}`);
    const raw = next();
    if (!raw?.startsWith('"')) throw new FilterError("value");
    const v = JSON.parse(raw) as string;
    const test = (x: unknown): boolean => {
      // Live: /payload co (or sw, eq) never matches a JSON payload as a whole, only its fields.
      if (x !== null && typeof x === "object") return false;
      const s = String(x);
      if (op === "eq") return s.toLowerCase() === v.toLowerCase();
      if (op === "co") return s.toLowerCase().includes(v.toLowerCase());
      if (op === "sw") return s.startsWith(v);
      throw new FilterError(`op ${op}`);
    };
    return (e) => values(e, t).some(test);
  };
  const pred = expr();
  if (i !== tokens.length) throw new FilterError("trailing tokens");
  return pred;
}

/** The values at a JSON-pointer path; arrays are searched without an index, as on the tenant. */
function values(e: FakeEvent, path: string): unknown[] {
  let current: unknown[] = [e];
  for (const seg of path.split("/").slice(1)) {
    current = current.flatMap((c) => {
      const v = c && typeof c === "object" ? (c as Record<string, unknown>)[seg] : undefined;
      return v === undefined ? [] : Array.isArray(v) ? v : [v];
    });
  }
  return current;
}

/** Whether an event belongs to one of the requested sources (the *-everything ones include their family). */
export function inSources(e: FakeEvent, requested: readonly string[]): boolean {
  const family = e.source.split("-")[0];
  return requested.some(
    (s) =>
      s === e.source ||
      s === `${family}-everything` ||
      (s === "environment-access" && ["log-access", "esv-access"].includes(e.source)),
  );
}
