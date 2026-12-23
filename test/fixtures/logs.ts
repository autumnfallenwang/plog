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

/** An event as the tenant stores it when it is too large for one entry: its JSON in two texts. */
export function split(e: FakeEvent, at = 0.5, laterMs = 0): [FakeEvent, FakeEvent] {
  const text = JSON.stringify(e.payload);
  const cut = Math.floor(text.length * at);
  const half = (timestamp: string, payload: string): FakeEvent => ({
    timestamp,
    type: "text/plain",
    source: e.source,
    payload,
  });
  const later = new Date(Date.parse(e.timestamp) + laterMs).toISOString();
  return [half(e.timestamp, text.slice(0, cut)), half(later, text.slice(cut))];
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

// ---- events the analysis commands know about (M7), shaped as the live tenants send them --------

/** A journey's end: AM-TREE-LOGIN-COMPLETED, as am-authentication has it. */
export function treeLogin(
  timestamp: string,
  result: "SUCCESSFUL" | "FAILED",
  tree = "Login",
  txid = "tx-login",
): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source: "am-authentication",
    payload: {
      _id: `id-${timestamp}`,
      eventName: "AM-TREE-LOGIN-COMPLETED",
      component: "Authentication",
      level: "INFO",
      realm: "/alpha",
      result,
      principal: ["demo@example.com"],
      entries: [{ info: { treeName: tree, authLevel: "0", ipAddress: "192.0.2.10" } }],
      timestamp,
      transactionId: txid,
    },
  };
}

/** A service account's login: the kind that keeps succeeding while people can't log in. */
export function moduleLogin(timestamp: string): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source: "am-authentication",
    payload: {
      _id: `id-${timestamp}`,
      eventName: "AM-LOGIN-COMPLETED",
      component: "Authentication",
      level: "INFO",
      result: "SUCCESSFUL",
      entries: [{ info: { moduleId: "Application", authLevel: "0" } }],
      timestamp,
      transactionId: "tx-machine",
    },
  };
}

/** A node of a journey that ran: AM-NODE-LOGIN-COMPLETED. */
export function nodeLogin(
  timestamp: string,
  node: string,
  outcome: string,
  tree = "Login",
  txid = "tx-login",
): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source: "am-authentication",
    payload: {
      _id: `id-${timestamp}-${node}`,
      eventName: "AM-NODE-LOGIN-COMPLETED",
      component: "Authentication",
      level: "INFO",
      entries: [{ info: { treeName: tree, displayName: node, nodeOutcome: outcome } }],
      timestamp,
      transactionId: txid,
    },
  };
}

/** An am-core message with whatever text, and an exception if given. */
export function amMessage(
  timestamp: string,
  message: string,
  o: { level?: string; logger?: string; exception?: string; txid?: string } = {},
): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source: "am-core",
    payload: {
      context: "default",
      level: o.level ?? "ERROR",
      logger: o.logger ?? "org.example.am.Widget",
      message,
      ...(o.exception ? { exception: o.exception } : {}),
      timestamp,
      transactionId: o.txid ?? "tx-0001",
    },
  };
}

/** A request in idm-access or environment-access: method, path, status. */
export function request(
  timestamp: string,
  method: string,
  path: string,
  statusCode: string,
  o: { source?: string; txid?: string; userId?: string } = {},
): FakeEvent {
  const source = o.source ?? "idm-access";
  return {
    timestamp,
    type: "application/json",
    source,
    payload: {
      _id: `id-${timestamp}`,
      eventName: source === "idm-access" ? "access" : "ESV-ACCESS-OUTCOME",
      http: { request: { method, path, secure: true } },
      response: {
        status: statusCode.startsWith("2") ? "SUCCESSFUL" : "FAILED",
        statusCode,
        elapsedTime: 12,
      },
      ...(source === "idm-access" ? { level: "INFO" } : { severity: "info" }),
      userId: o.userId ?? "11111111-2222-4333-8444-555555555555",
      timestamp,
      transactionId: o.txid ?? "tx-0002",
    },
  };
}

/** What was done to a record, as idm-activity has it: at level INFO, the message empty. */
export function recordChange(
  timestamp: string,
  operation: string,
  objectId: string,
  more: Record<string, unknown> = {},
): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source: "idm-activity",
    payload: {
      eventName: "activity",
      level: "INFO",
      message: "",
      operation,
      objectId,
      changedFields: [],
      status: "SUCCESS",
      userId: "33333333-2222-4333-8444-555555555555",
      timestamp,
      transactionId: "tx-0003",
      ...more,
    },
  };
}

/** One sync of a record by a mapping (idm-sync), also at level INFO when it failed. */
export function sync(
  timestamp: string,
  mapping: string,
  more: Record<string, unknown> = {},
): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source: "idm-sync",
    payload: {
      eventName: "sync",
      level: "INFO",
      mapping,
      action: "CREATE",
      situation: "ABSENT",
      status: "SUCCESS",
      message: null,
      sourceObjectId: "managed/alpha_thing/44444444-2222-4333-8444-555555555555",
      timestamp,
      transactionId: "tx-0003",
      ...more,
    },
  };
}

/** idm-access's most frequent event: a scheduled task, without an HTTP request. */
export function scheduledTask(timestamp: string, status = "SUCCESSFUL"): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source: "idm-access",
    payload: {
      eventName: "access",
      level: "INFO",
      request: { operation: "ScheduledTask", detail: { taskName: "scanner" } },
      response: { status, statusCode: null, elapsedTime: 3 },
      timestamp,
      transactionId: "tx-task",
    },
  };
}

/** Events as a saved .jsonl file has them. */
export function jsonl(events: readonly FakeEvent[]): string {
  return events.map((e) => `${JSON.stringify(e)}\n`).join("");
}

// ---- config changes (M8) ------------------------------------------------------------------------

const ADMIN = "aaaaaaaa-1111-4222-8333-444444444444";

/** An am-config event: names the changed fields, never their values. */
export function amConfig(
  timestamp: string,
  service: string,
  name: string,
  changedFields: string[] | undefined,
  o: { txid?: string; operation?: string; userId?: string; session?: string } = {},
): FakeEvent {
  const inner = service === "ScriptingService" ? "ou=scriptConfigurations," : "";
  return {
    timestamp,
    type: "application/json",
    source: "am-config",
    payload: {
      eventName: "AM-CONFIG-CHANGE",
      level: "INFO",
      objectId: `ou=${name},${inner}ou=default,ou=OrganizationConfig,ou=1.0,ou=${service},ou=services,o=alpha,ou=services,ou=am-config`,
      operation: o.operation ?? "UPDATE",
      realm: "/alpha",
      ...(changedFields ? { changedFields } : {}),
      userId: `id=${o.userId ?? ADMIN},ou=user,ou=am-config`,
      trackingIds: [o.session ?? "session-1"],
      timestamp,
      transactionId: o.txid ?? `tx-${timestamp}`,
    },
  };
}

/** AM's note that an instance started. */
export function amBoot(timestamp: string): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source: "am-config",
    payload: {
      eventName: "AM-BOOT-JSON-UPDATED",
      objectId: "boot.json",
      operation: "UPDATE",
      timestamp,
    },
  };
}

/** An idm-config event: the object before and after. */
export function idmConfig(
  timestamp: string,
  objectId: string,
  before: unknown,
  after: unknown,
  operation = "UPDATE",
): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source: "idm-config",
    payload: {
      eventName: "CONFIG",
      level: "INFO",
      objectId,
      operation,
      ...(before ? { before } : {}),
      ...(after ? { after } : {}),
      changedFields: [],
      userId: ADMIN,
      timestamp,
      transactionId: `tx-${timestamp}`,
    },
  };
}

/** idm-core's line when an IDM instance is up. */
export function idmReady(timestamp: string): FakeEvent {
  return { timestamp, type: "text/plain", source: "idm-core", payload: "OpenIDM ready" };
}

/** am-activity's note of a new admin session: the person and the session's id. */
export function sessionCreated(timestamp: string, userId: string, session: string): FakeEvent {
  return {
    timestamp,
    type: "application/json",
    source: "am-activity",
    payload: {
      eventName: "AM-SESSION-CREATED",
      level: "INFO",
      userId: `id=${userId},ou=user,ou=am-config`,
      trackingIds: [session],
      timestamp,
      transactionId: "tx-session",
    },
  };
}
