import { UsageError } from "./exit";

/**
 * Filters the tenant applies (ADR 0008). pctl sent -q and --txid to the tenant but filtered levels
 * after download, and re-checked --txid on payload.transactionId (dropping JSON events that keep
 * the id elsewhere). plog sends all three and filters nothing after download except noise.
 *
 * What the live check found (a sandbox tenant, 2026-12-21; plan Q6, Q7):
 * - Every source carries JSON payloads except idm-core, whose payloads are text lines in Java
 *   logging's layout: a header line ("[47] Dec 21, 2026 6:00:00.000 PM <logger> <method>"), then
 *   a line that starts with the level ("WARNING: …"), then any stack trace, one event each.
 * - JSON payloads hold the level in /payload/level (AM, IDM, WS audit and debug sources) or, for
 *   environment-access, /payload/severity in lower case.
 * - eq and co ignore case; sw doesn't. A path without its leading / is an opaque 500.
 * - One request can name several sources, and one filter can mix field paths and text matches.
 */

export type Level = "error" | "warn" | "info" | "debug" | "all";

/** pctl's level words (core/conn/log_models.py, LOG_LEVEL_MAP), each level with the more severe. */
const ERROR = ["SEVERE", "ERROR", "FATAL"];
const WARN = [...ERROR, "WARNING", "WARN", "CONFIG"];
const INFO = [...WARN, "INFO", "INFORMATION"];
const DEBUG = [...INFO, "DEBUG", "FINE", "FINER", "FINEST"];
export const LEVEL_WORDS: Record<Exclude<Level, "all">, readonly string[]> = {
  error: ERROR,
  warn: WARN,
  info: INFO,
  debug: DEBUG,
};

/** Sources whose payloads are text. Every other source is JSON (checked live, all 21). */
export const TEXT_SOURCES: ReadonlySet<string> = new Set(["idm-core"]);

/**
 * --level as one tenant-side filter that covers the three places a level sits, so it works on
 * any source and any mix of them (live: the same events as a filter written per shape).
 */
export function levelFilter(level: Level): string | undefined {
  if (level === "all") return undefined;
  return LEVEL_WORDS[level]
    .flatMap((w) => [
      `/payload/level eq "${w}"`,
      `/payload/severity eq "${w}"`,
      `/payload sw "${w}:"`,
    ])
    .join(" or ");
}

/** -q and --level together: both must hold. */
export function combine(query?: string, level?: string): string | undefined {
  if (query && level) return `(${query}) and (${level})`;
  return query ?? level;
}

/** The filter's text outside quoted values, and a way to rebuild it after editing that text. */
function outsideQuotes(filter: string): { parts: string[]; code: number[] } {
  const parts = filter.split(/("(?:[^"\\]|\\.)*")/);
  return { parts, code: parts.map((_, i) => i).filter((i) => i % 2 === 0) };
}

const BARE_PATH = /(^|[\s(!])([A-Za-z_][\w.-]*(?:\/[\w.-]+)*)(\s+(?:eq|co|sw|gt|ge|lt|le|pr)\b)/g;

/**
 * Refuses a field path without its leading / before sending: the tenant answers it with an
 * opaque 500 (live), which looks like an outage. The error shows the fixed filter.
 */
export function checkQuery(query: string, retry: (fixed: string) => string): void {
  const { parts, code } = outsideQuotes(query);
  const bare: string[] = [];
  for (const i of code) {
    parts[i] = (parts[i] as string).replace(
      BARE_PATH,
      (_m, pre: string, path: string, op: string) => {
        if (path === "true" || path === "false") return `${pre}${path}${op}`;
        bare.push(path);
        return `${pre}/${path}${op}`;
      },
    );
  }
  if (bare.length === 0) return;
  const fixed = parts.join("");
  throw new UsageError({
    message: `the filter path ${bare[0]} needs a leading / (/${bare[0]}).`,
    why: "The tenant answers a path without it with an unexplained HTTP 500. Paths are JSON pointers into the event: /payload/level, /payload/entries/info/treeName.",
    tries: [retry(fixed)],
  });
}

/** Whether a filter matches JSON fields (as opposed to whole text payloads). */
export function usesFieldPath(filter: string): boolean {
  const { parts, code } = outsideQuotes(filter);
  return code.some((i) => /\/payload\/[\w]/.test(parts[i] as string));
}

/** Whether a filter only matches whole payloads as text, which JSON payloads never do (live). */
export function onlyTextMatch(filter: string): boolean {
  const { parts, code } = outsideQuotes(filter);
  const whole = code.some((i) => /\/payload\s+(?:co|sw|eq)\b/.test(parts[i] as string));
  return whole && !code.some((i) => /(^|[\s(!])\/(?!payload\s)\w/.test(parts[i] as string));
}

/** The first quoted value in a filter, unquoted: what the "or /payload co" form looks for. */
export function firstValue(filter: string): string | undefined {
  const m = filter.match(/"((?:[^"\\]|\\.)*)"/);
  return m?.[1];
}
