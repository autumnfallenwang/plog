import { valuesAt } from "./events";
import { UsageError } from "./exit";
import type { LogEvent } from "./logapi";

/**
 * The tenant's _queryFilter, evaluated by plog on a saved file (--in, ADR 0023). The rules are the
 * ones checked live: eq and co ignore case, sw doesn't; arrays are searched without an index; a
 * path to a whole payload matches only a text payload, never a JSON one.
 */

export type EventFilter = (e: LogEvent) => boolean;

type Token = { kind: "string" | "word" | "paren"; text: string };

function tokenize(filter: string): Token[] {
  const tokens: Token[] = [];
  const re = /\s*(?:("(?:[^"\\]|\\.)*")|([()!])|([^\s()!"]+))/gy;
  let at = 0;
  while (at < filter.length) {
    if (/^\s*$/.test(filter.slice(at))) break;
    re.lastIndex = at;
    const m = re.exec(filter);
    if (!m) throw bad(filter, "a quote isn't closed");
    at = re.lastIndex;
    if (m[1] !== undefined) tokens.push({ kind: "string", text: unquote(m[1]) });
    else if (m[2] !== undefined) tokens.push({ kind: "paren", text: m[2] });
    else tokens.push({ kind: "word", text: m[3] as string });
  }
  return tokens;
}

function unquote(quoted: string): string {
  try {
    return JSON.parse(quoted) as string;
  } catch {
    return quoted.slice(1, -1).replace(/\\(.)/g, "$1");
  }
}

function bad(filter: string, problem: string): UsageError {
  return new UsageError({
    message: `plog can't read the filter ${filter}: ${problem}.`,
    why: 'A filter is path, operator, value: /payload/level eq "ERROR"; join with and, or, ! and parentheses.',
    tries: ["plog help filters"],
  });
}

const OPERATORS = new Set(["eq", "co", "sw", "gt", "ge", "lt", "le"]);

export function compileFilter(filter: string): EventFilter {
  const tokens = tokenize(filter);
  let i = 0;
  const word = (text: string) => tokens[i]?.kind === "word" && tokens[i]?.text === text;

  const any = (): EventFilter => {
    const parts = [every()];
    while (word("or")) {
      i++;
      parts.push(every());
    }
    return parts.length === 1 ? (parts[0] as EventFilter) : (e) => parts.some((p) => p(e));
  };
  const every = (): EventFilter => {
    const parts = [one()];
    while (word("and")) {
      i++;
      parts.push(one());
    }
    return parts.length === 1 ? (parts[0] as EventFilter) : (e) => parts.every((p) => p(e));
  };
  const one = (): EventFilter => {
    const t = tokens[i++];
    if (!t) throw bad(filter, "it ends too early");
    if (t.kind === "paren" && t.text === "!") {
      const inner = one();
      return (e) => !inner(e);
    }
    if (t.kind === "paren" && t.text === "(") {
      const inner = any();
      if (tokens[i]?.text !== ")" || tokens[i]?.kind !== "paren")
        throw bad(filter, "a ) is missing");
      i++;
      return inner;
    }
    if (t.kind === "word" && (t.text === "true" || t.text === "false"))
      return () => t.text === "true";
    if (t.kind !== "word" || !t.text.startsWith("/")) throw bad(filter, `${t.text} isn't a path`);
    const path = t.text
      .slice(1)
      .split("/")
      .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
    const op = tokens[i++];
    if (op?.kind === "word" && op.text === "pr") return (e) => valuesAt(e, path).length > 0;
    if (op?.kind !== "word" || !OPERATORS.has(op.text)) {
      throw bad(filter, `${op?.text ?? "nothing"} after ${t.text} isn't an operator`);
    }
    const value = tokens[i++];
    if (!value || value.kind === "paren") throw bad(filter, `${op.text} needs a value`);
    const test = comparison(op.text, value.text);
    return (e) => valuesAt(e, path).some(test);
  };

  const run = any();
  if (i < tokens.length) throw bad(filter, `unexpected ${tokens[i]?.text}`);
  return run;
}

function comparison(op: string, wanted: string): (v: unknown) => boolean {
  const low = wanted.toLowerCase();
  const n = Number(wanted);
  return (v) => {
    if (v === null || v === undefined || typeof v === "object") return false;
    const s = String(v);
    if (op === "eq") return s.toLowerCase() === low;
    if (op === "co") return s.toLowerCase().includes(low);
    if (op === "sw") return s.startsWith(wanted);
    const [a, b] = typeof v === "number" && !Number.isNaN(n) ? [v, n] : [s, wanted];
    if (op === "gt") return a > b;
    if (op === "ge") return a >= b;
    if (op === "lt") return a < b;
    return a <= b;
  };
}
