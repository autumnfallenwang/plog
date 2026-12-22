import { UsageError } from "./exit";
import { DAY_MS, HOUR_MS, MINUTE_MS, SECOND_MS } from "./time";

/**
 * `plog watch --until`: a small fixed language, so a mistyped condition is refused instead of
 * waited on for ever (ADR 0025). Conditions are joined with `or`; the first one met ends the watch.
 */

/** What can be counted: login results as the tenant writes them, and watch's own counts. */
export const COUNTED = ["errors", "warnings", "new", "5xx", "changes"] as const;
export const LOGIN_RESULTS = ["SUCCESSFUL", "FAILED"] as const;

/**
 * Events reach tail 20–40 s after they happen (live, three tenants), so that something did not
 * happen can only be said a minute later.
 */
export const LATE_MS = MINUTE_MS;

export type Condition =
  | { kind: "restart"; text: string }
  | { kind: "text"; text: string; words: string }
  | { kind: "count"; text: string; name: string; min: number; within?: number }
  | { kind: "absent"; text: string; name: string; for: number };

const FORMS = [
  '--until "restart ready"',
  '--until "no SUCCESSFUL for 10m"',
  '--until "FAILED>5/1m"',
  '--until "new>0"',
  "--until 'text \"Connection refused\"'",
];

export function parseUntil(given: string, command: string): Condition[] {
  // " or " inside quotes belongs to the text being looked for.
  const parts = given.match(/(?:"[^"]*"|(?!\s+or\s)[^"])+/gi) ?? [];
  const conditions = parts.map((p) => p.replace(/^\s*or\s+/i, "").trim()).filter(Boolean);
  if (conditions.length === 0) throw unknown(given, command);
  return conditions.map((c) => one(c, given, command));
}

function one(c: string, given: string, command: string): Condition {
  if (/^restart\s+ready$/i.test(c)) return { kind: "restart", text: "restart ready" };
  const text = /^text\s+"([^"]+)"$/i.exec(c) ?? /^text\s+([^"\s]+)$/i.exec(c);
  if (text) return { kind: "text", text: c, words: text[1] as string };
  const absent = /^no\s+(\S+)\s+(?:for|in)\s+(\S+)$/i.exec(c);
  if (absent) {
    const span = spanOf(absent[2] as string);
    const name = nameOf(absent[1] as string);
    if (span === undefined || name === undefined) throw unknown(given, command, absent[1]);
    return { kind: "absent", text: `no ${name} for ${absent[2]}`, name, for: span };
  }
  const count = /^(\S+?)\s*(>=|>)\s*(\d+)(?:\s*(?:\/|in|per)\s*(\S+))?$/i.exec(c);
  if (count) {
    const name = nameOf(count[1] as string);
    const within = count[4] === undefined ? undefined : spanOf(count[4]);
    if (name === undefined) throw unknown(given, command, count[1]);
    if (count[4] !== undefined && within === undefined) throw unknown(given, command);
    const min = Number(count[3]) + (count[2] === ">" ? 1 : 0);
    return { kind: "count", text: c, name, min: Math.max(1, min), within };
  }
  throw unknown(given, command);
}

function nameOf(word: string): string | undefined {
  const w = word.toLowerCase();
  return (
    COUNTED.find((n) => n === w || n === `${w}s`) ??
    LOGIN_RESULTS.find((n) => n.toLowerCase() === w)
  );
}

const UNITS: Record<string, number> = { s: SECOND_MS, m: MINUTE_MS, h: HOUR_MS, d: DAY_MS };

/** `10m`, or a bare unit for one of it: `min`, `m`, `hour`. */
function spanOf(text: string): number | undefined {
  const m = /^(\d*)\s*(s|sec|m|min|minute|h|hour|d|day)s?$/i.exec(text);
  if (!m) return undefined;
  const n = m[1] === "" ? 1 : Number(m[1]);
  return n > 0 ? n * (UNITS[(m[2] as string)[0]?.toLowerCase() as string] as number) : undefined;
}

function unknown(given: string, command: string, name?: string): UsageError {
  return new UsageError({
    message:
      name === undefined
        ? `--until ${JSON.stringify(given)} isn't a condition plog knows.`
        : `--until ${JSON.stringify(given)}: plog doesn't count ${JSON.stringify(name)}.`,
    why: `It is one of: restart ready; no <what> for <time>; <what> > <n>, with /<time> for a rate; text "<words>"; or several joined with "or". <what> is ${[...LOGIN_RESULTS, ...COUNTED].join(", ")}.`,
    tries: FORMS.map((f) => `${command} ${f}`),
  });
}

/** The sources one of which must be read for a condition to be met. */
export function sourcesOf(c: Condition): readonly string[] {
  if (c.kind === "restart") return ["am-config", "idm-core"];
  if (c.kind === "text") return [];
  if ((LOGIN_RESULTS as readonly string[]).includes(c.name)) return ["am-authentication"];
  if (c.name === "5xx") return ["idm-access"];
  if (c.name === "changes") return ["am-config", "idm-config", "environment-access"];
  return [];
}
