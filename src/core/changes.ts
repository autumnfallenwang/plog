import { type Change, diff, newDuplicates } from "./diff";
import { textOf, timeOf, txidOf, valuesAt } from "./events";
import { isPlainObject } from "./json";
import type { LogEvent } from "./logapi";
import { MINUTE_MS } from "./time";

/**
 * What changed in a tenant, from its own audit events (ADR 0024). Starts from pctl's log changes
 * (services/log/change_service.py): its object id patterns are the map below, read the other way
 * round, so every change is named without asking for one object first.
 */

export interface ConfigChange {
  at: string;
  by: string;
  /** What the event itself says, when plog found the person another way (see attribute). */
  recordedAs?: string;
  /** The admin session it was made in. */
  tracking: string[];
  source: string;
  type: string;
  object: string;
  op: string;
  realm?: string;
  /** For am-config: the names of the changed fields; for idm-config see `changes`. */
  fields?: string[];
  /** A journey save: how many nodes it wrote, and which kinds really changed. */
  nodes?: { written: number; changed: string[] };
  changes?: Change[];
  flags: string[];
  txid?: string;
}

/**
 * The filter that keeps only changes, in every source at once: config events have no HTTP method,
 * so they pass. Saying it with `pr` took the tenant a fifth longer (live).
 */
export const CHANGES_FILTER = '!(/payload/http/request/method eq "GET")';
export const CHANGES_SOURCES = ["am-config", "idm-config", "environment-access"];
/**
 * idm-core says this once an IDM instance is up. Asked with eq: a day of idm-core took the tenant
 * 4–13 s, and 40–146 s with sw or co (live).
 */
export const READY = "OpenIDM ready";
const AM_BOOT = "AM-BOOT-JSON-UPDATED";

/** pctl's names for object kinds, by the start of an idm-config object id. */
const IDM_TYPES: Record<string, string> = {
  "provisioner.openicf": "connector",
  "repo.ds": "repo",
};
/** By the AM service an object belongs to. */
const AM_TYPES: Record<string, string> = {
  ScriptingService: "script",
  authenticationTreesService: "journey",
  sunFMSAML2MetadataService: "saml",
  sunFMCOTConfigService: "circle-of-trust",
  AgentService: "agent",
};
const BOOKKEEPING = new Set(["lastModifiedDate", "lastModifiedBy"]);

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/** "id=<id>,ou=user,ou=am-config" → "<id>"; IDM and the environment API give the id alone. */
function person(userId: unknown): string {
  const id = str(userId) ?? "?";
  return /^id=([^,]+),/.exec(id)?.[1] ?? id;
}

/** AM saves journeys as its own internal user, whoever pressed save (live: all of a sandbox's). */
export const INTERNAL_USER = "dsameuser";

function trackingOf(p: Record<string, unknown>): string[] {
  return Array.isArray(p.trackingIds) ? p.trackingIds.filter((t) => typeof t === "string") : [];
}

/** Which person each admin session belongs to, from any events that name both. */
export function sessionPeople(events: readonly LogEvent[]): Map<string, string> {
  const people = new Map<string, string>();
  for (const e of events) {
    const p = isPlainObject(e.payload) ? e.payload : {};
    const who = person(p.userId);
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(who)) continue;
    for (const t of trackingOf(p)) people.set(t, who);
  }
  return people;
}

/** Names the person behind AM's internal user where the session tells; returns what is left. */
export function attribute(
  changes: readonly ConfigChange[],
  people: ReadonlyMap<string, string>,
): ConfigChange[] {
  return changes.filter((c) => {
    if (c.by !== INTERNAL_USER) return false;
    const who = c.tracking.map((t) => people.get(t)).find((w) => w !== undefined);
    if (who === undefined) return true;
    c.recordedAs = c.by;
    c.by = who;
    return false;
  });
}

/** An AM object's name, kind and service, from its LDAP name. */
export function amObject(objectId: string): { name: string; type: string; service: string } {
  const parts = objectId
    .split(/(?<!\\),/)
    .map((s) => s.trim().replace(/^\w+=/, "").replace(/\\(.)/g, "$1"));
  const config = parts.findIndex((p) => p === "OrganizationConfig" || p === "GlobalConfig");
  const service = (config === -1 ? undefined : parts[config + 2]) ?? parts[1] ?? "?";
  const type = AM_TYPES[service] ?? (/Node$/.test(service) ? "node" : service);
  return { name: parts[0] ?? objectId, type, service };
}

export function idmObject(objectId: string): { name: string; type: string } {
  const slash = objectId.indexOf("/");
  const kind = slash === -1 ? objectId : objectId.slice(0, slash);
  return {
    type: IDM_TYPES[kind] ?? kind,
    name: slash === -1 ? objectId : objectId.slice(slash + 1),
  };
}

/** What an environment write is, from its path. */
export function environmentObject(
  method: string,
  path: string,
): { type: string; name: string; op: string } {
  const p = path.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/s, "");
  const word = method === "PUT" ? "SET" : method === "DELETE" ? "DELETE" : method;
  const esv = /^\/environment\/(variables|secrets)\/([^/]+)(\/versions(?:\/([^/]+))?)?/.exec(p);
  if (esv) {
    const [, kind, name = "?", versions, version] = esv;
    const op = version
      ? `${word === "DELETE" ? "DELETE" : "SET STATUS OF"} VERSION ${version}`
      : versions
        ? "NEW VERSION"
        : word;
    return { type: kind === "variables" ? "esv-variable" : "esv-secret", name, op };
  }
  if (p === "/environment/startup") return { type: "restart", name: "AM and IDM", op: "RESTART" };
  const promotion = /^\/environment\/promotion\/?(.*)$/.exec(p);
  if (promotion) return { type: "promotion", name: promotion[1] || "?", op: word };
  const session = /^\/environment\/direct-configuration\/session\/(\w+)/.exec(p);
  if (session)
    return { type: "direct-config", name: "session", op: (session[1] as string).toUpperCase() };
  if (/^\/keys\b/.test(p))
    return { type: "log-key", name: p, op: word === "POST" ? "CREATE" : word };
  return { type: "environment", name: p, op: word };
}

/** At least half of an object's top-level keys gone, and three or more. */
function isFullReplace(before: unknown, after: unknown): [number, number] | undefined {
  if (!isPlainObject(before) || !isPlainObject(after)) return undefined;
  const keys = Object.keys(before).filter((k) => !k.startsWith("_"));
  const gone = keys.filter((k) => !Object.hasOwn(after, k)).length;
  return gone >= 3 && gone >= keys.length / 2 ? [gone, keys.length] : undefined;
}

function idmChange(e: LogEvent, p: Record<string, unknown>, mask: boolean): ConfigChange {
  const { type, name } = idmObject(str(p.objectId) ?? "?");
  const op = str(p.operation) ?? "?";
  const flags: string[] = [];
  const both = isPlainObject(p.before) && isPlainObject(p.after);
  const changes = both ? diff(p.before, p.after, mask) : undefined;
  if (changes?.length === 0) flags.push("no_change: the object is the same before and after");
  const replaced = isFullReplace(p.before, p.after);
  if (replaced) flags.push(`full_replace: ${replaced[0]} of ${replaced[1]} top-level keys removed`);
  if (both) {
    for (const d of newDuplicates(p.before, p.after).slice(0, 3))
      flags.push(`duplicate_entry: ${d}`);
  }
  return {
    at: String(e.timestamp),
    by: person(p.userId),
    tracking: trackingOf(p),
    source: "idm-config",
    type,
    object: name,
    op,
    ...(changes?.length ? { changes } : {}),
    flags,
    txid: txidOf(e),
  };
}

function environmentChange(e: LogEvent, p: Record<string, unknown>): ConfigChange {
  const [method] = valuesAt(p, ["http", "request", "method"]);
  const [path] = valuesAt(p, ["http", "request", "path"]);
  const [status] = valuesAt(p, ["response", "statusCode"]);
  const { type, name, op } = environmentObject(String(method ?? "?"), String(path ?? "?"));
  const code = Number(status);
  return {
    at: String(e.timestamp),
    by: person(p.userId),
    tracking: trackingOf(p),
    source: "environment-access",
    type,
    object: name,
    op,
    flags: code >= 400 ? [`failed: HTTP ${code}`] : [],
    txid: txidOf(e),
  };
}

/** One transaction in am-config: a journey with its nodes, or one or more objects of any kind. */
function amChanges(
  events: ReadonlyArray<{ e: LogEvent; p: Record<string, unknown> }>,
): ConfigChange[] {
  const parts = events.map(({ e, p }) => {
    const listed = Array.isArray(p.changedFields) ? p.changedFields.map(String) : undefined;
    const op = str(p.operation) ?? "?";
    return {
      e,
      p,
      op,
      ...amObject(str(p.objectId) ?? "?"),
      fields: listed?.filter((f) => !BOOKKEEPING.has(f)),
      // A create or a delete lists no fields, and is a change all the same.
      changed: op !== "UPDATE" || !listed || listed.some((f) => !BOOKKEEPING.has(f)),
    };
  });
  const one = (x: (typeof parts)[number], flags: string[]): ConfigChange => ({
    at: String(x.e.timestamp),
    by: person(x.p.userId),
    tracking: trackingOf(x.p),
    source: "am-config",
    type: x.type,
    object: x.type === "node" ? `${x.service} ${x.name}` : x.name,
    op: x.op,
    ...(str(x.p.realm) ? { realm: x.p.realm as string } : {}),
    ...(x.fields?.length ? { fields: x.fields } : {}),
    flags,
    txid: txidOf(x.e),
  });
  const UNCHANGED = "no_change: the save lists no changed field";
  // A journey save writes the journey and every node in it, changed or not; the editor also saves
  // nodes on their own. Either way it is one change, on the journey if there is exactly one.
  const nodes = parts.filter((x) => x.type === "node");
  const journeys = parts.filter((x) => x.type === "journey");
  const head = journeys.length === 1 ? journeys[0] : nodes.length > 1 ? nodes[0] : undefined;
  if (!head) return parts.map((x) => one(x, x.changed ? [] : [UNCHANGED]));
  const changedNodes = nodes.filter((x) => x.changed);
  const kinds = new Map<string, number>();
  for (const x of changedNodes) {
    const fields = x.fields?.length ? `(${x.fields.join(",")})` : "";
    const k = `${x.op === "UPDATE" ? "" : `${x.op} `}${x.service}${fields}`;
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  }
  const quiet = changedNodes.length === 0 && (head.type === "node" || !head.changed);
  const { fields, ...save } = one(head, quiet ? [UNCHANGED] : []);
  return [
    {
      ...save,
      // Several nodes: their own fields are in `nodes`, and no single one names the save.
      ...(head.type === "node" ? { object: `${nodes.length} nodes` } : fields ? { fields } : {}),
      ...(nodes.length
        ? {
            nodes: {
              written: nodes.length,
              changed: [...kinds].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)),
            },
          }
        : {}),
    },
    ...parts
      .filter((x) => x !== head && x.type !== "node")
      .map((x) => one(x, x.changed ? [] : [UNCHANGED])),
  ];
}

export interface Starts {
  idm: number[];
  am: number[];
}

/** Requests that change nothing. A tool's HEAD on the log keys was listed as four changes (live). */
const READS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/** Whether readChanges makes something of an event: a config or environment write, or a start. */
export function isChangeEvent(e: LogEvent): boolean {
  const text = textOf(e);
  if (text !== undefined) return text.trim() === READY;
  const p = isPlainObject(e.payload) ? e.payload : {};
  if (p.eventName === AM_BOOT) return true;
  if (e.source === "am-config" || e.source === "idm-config") return p.objectId !== undefined;
  if (!/^(environment|esv|promo|log)-access$/.test(e.source ?? "")) return false;
  const [method] = valuesAt(p, ["http", "request", "method"]);
  return typeof method === "string" && !READS.has(method);
}

/** Whether a save changed nothing (see the no_change flag). */
export function isUnchanged(c: ConfigChange): boolean {
  return c.flags.some((f) => f.startsWith("no_change"));
}

/** A change in one line, for watch and incident; plog changes has the values. */
export function changeLine(c: ConfigChange, by = c.by): string {
  const what = c.nodes
    ? ` (${c.nodes.written} nodes, changed: ${c.nodes.changed.slice(0, 3).join(", ") || "none"})`
    : c.fields?.length
      ? ` (${c.fields.slice(0, 5).join(", ")})`
      : c.changes?.length
        ? ` (${c.changes
            .slice(0, 3)
            .map((d) => d.path)
            .join(", ")}${c.changes.length > 3 ? `, ${c.changes.length - 3} more` : ""})`
        : "";
  const flags = c.flags.length ? ` [${c.flags.join("; ")}]` : "";
  if (c.type === "restart") return `restart of AM and IDM asked for by ${by}${flags}`;
  return `${c.type} ${c.object} ${c.op}${what} by ${by}${flags}`;
}

/**
 * Every change in some events, oldest first, and when IDM and AM instances started. `mask` hides
 * secrets in the diffs (--mask).
 */
export function readChanges(
  events: readonly LogEvent[],
  mask = false,
): {
  changes: ConfigChange[];
  starts: Starts;
} {
  const changes: ConfigChange[] = [];
  const starts: Starts = { idm: [], am: [] };
  const saves = new Map<string, Array<{ e: LogEvent; p: Record<string, unknown> }>>();
  for (const e of events) {
    if (!isChangeEvent(e)) continue;
    if (textOf(e) !== undefined) {
      starts.idm.push(timeOf(e));
      continue;
    }
    const p = e.payload as Record<string, unknown>;
    if (p.eventName === AM_BOOT) starts.am.push(timeOf(e));
    else if (e.source === "am-config") {
      const key = txidOf(e) ?? `${e.timestamp}`;
      const save = saves.get(key);
      if (save) save.push({ e, p });
      else saves.set(key, [{ e, p }]);
    } else if (e.source === "idm-config") changes.push(idmChange(e, p, mask));
    else changes.push(environmentChange(e, p));
  }
  for (const save of saves.values()) changes.push(...amChanges(save));
  changes.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  starts.idm.sort((a, b) => a - b);
  starts.am.sort((a, b) => a - b);
  return { changes, starts };
}

export interface Restart {
  /** When and who asked for it (POST /environment/startup). */
  asked?: string;
  by?: string;
  /** Instances that came up after it, as minutes after `asked`; or their times, when nobody asked. */
  idm_ready: string[];
  am_started: string[];
}

/** After this long, a start is no longer the answer to a request. */
const RESTART_MS = 30 * MINUTE_MS;

/** Requests to restart with the starts that followed; then the starts nobody asked for. */
export function restarts(changes: readonly ConfigChange[], starts: Starts): Restart[] {
  const asked = changes.filter(
    (c) => c.type === "restart" && !c.flags.some((f) => f.startsWith("failed")),
  );
  const times = asked.map((c) => Date.parse(c.at));
  /** The latest request before a start, if it is recent enough. */
  const cause = (t: number) => {
    const i = times.findLastIndex((a) => a <= t);
    return i !== -1 && t - (times[i] as number) <= RESTART_MS ? i : -1;
  };
  const out: Restart[] = asked.map((c) => ({
    asked: c.at,
    by: c.by,
    idm_ready: [],
    am_started: [],
  }));
  const alone: Array<Restart & { t: number }> = [];
  for (const [kind, list] of [
    ["idm_ready", starts.idm],
    ["am_started", starts.am],
  ] as const) {
    for (const t of list) {
      const i = cause(t);
      if (i !== -1)
        (out[i] as Restart)[kind].push(`+${Math.round((t - (times[i] as number)) / MINUTE_MS)}m`);
      else {
        const near = alone.find((a) => Math.abs(a.t - t) <= RESTART_MS);
        const target = near ?? { t, idm_ready: [], am_started: [] };
        if (!near) alone.push(target);
        target[kind].push(new Date(t).toISOString());
      }
    }
  }
  const at = (r: Restart) => Date.parse(r.asked ?? r.idm_ready[0] ?? r.am_started[0] ?? "");
  return [...out, ...alone.map(({ t: _, ...r }) => r)].sort((a, b) => at(a) - at(b));
}
