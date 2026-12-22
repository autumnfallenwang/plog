import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { Home } from "./config";
import { ExitCode, PlogError, UsageError } from "./exit";
import { isPlainObject } from "./json";
import { closest } from "./suggest";

/**
 * stats presets: what to count for the usual questions about a PAIC tenant (ADR 0023). The field
 * names and values were checked live on sandbox, dev and staging tenants in M7.
 */

export interface Preset {
  name: string;
  description: string;
  sources: readonly string[];
  /** _queryFilter, sent to the tenant. */
  query?: string;
  group: readonly string[];
  /** The value of the first group field that means "it works": its absence is an anomaly. */
  good?: string;
}

const WRITES =
  '(/payload/http/request/method eq "PUT" or /payload/http/request/method eq "POST" or /payload/http/request/method eq "PATCH" or /payload/http/request/method eq "DELETE")';

export const BUILT_IN_PRESETS: readonly Preset[] = [
  {
    name: "logins",
    description: "journeys completed, by result (people's logins, not service accounts')",
    sources: ["am-authentication"],
    query: '/payload/eventName eq "AM-TREE-LOGIN-COMPLETED"',
    group: ["result"],
    good: "SUCCESSFUL",
  },
  {
    name: "idm-traffic",
    description: "IDM's REST calls by method and status (scheduled tasks left out)",
    sources: ["idm-access"],
    query: "/payload/http/request/method pr",
    group: ["http/request/method", "response/statusCode"],
  },
  {
    name: "esv-writes",
    description: "changes to ESV variables and secrets, by method and status",
    sources: ["environment-access"],
    query: `${WRITES} and (/payload/http/request/path co "/environment/variables" or /payload/http/request/path co "/environment/secrets")`,
    group: ["http/request/method", "response/statusCode"],
  },
  {
    name: "restarts",
    description: "restarts asked for (POST /environment/startup, which applies ESV changes)",
    sources: ["environment-access"],
    query:
      '/payload/http/request/method eq "POST" and /payload/http/request/path co "/environment/startup"',
    group: ["response/statusCode"],
  },
];

export const PRESETS_FILE = "presets.yaml";

/** The built-in presets with the user's own from <home>/presets.yaml, which win by name. */
export function loadPresets(home: Home): Preset[] {
  const file = join(home.dir, PRESETS_FILE);
  const all = new Map(BUILT_IN_PRESETS.map((p) => [p.name, p]));
  if (!existsSync(file)) return [...all.values()];
  let body: unknown;
  try {
    body = parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw broken(file, `it isn't YAML plog can read (${firstLine(e)})`);
  }
  const presets = isPlainObject(body) ? body.presets : undefined;
  if (!isPlainObject(presets)) throw broken(file, "it needs a presets: map of name to preset");
  for (const [name, p] of Object.entries(presets)) {
    const list = (v: unknown): string[] | undefined =>
      typeof v === "string"
        ? v.split(",").map((s) => s.trim())
        : Array.isArray(v) && v.every((x) => typeof x === "string")
          ? (v as string[])
          : undefined;
    if (!isPlainObject(p)) throw broken(file, `${name} isn't a map`);
    const sources = list(p.sources);
    const group = list(p.group);
    if (!sources?.length) throw broken(file, `${name} needs sources`);
    if (!group?.length) throw broken(file, `${name} needs group (the fields to count by)`);
    for (const k of ["query", "good", "description"]) {
      if (p[k] !== undefined && typeof p[k] !== "string")
        throw broken(file, `${name}: ${k} is text`);
    }
    all.set(name, {
      name,
      description: (p.description as string) ?? "from presets.yaml",
      sources,
      group,
      query: p.query as string | undefined,
      good: p.good as string | undefined,
    });
  }
  return [...all.values()];
}

function firstLine(e: unknown): string {
  return String(e instanceof Error ? e.message : e).split("\n")[0] as string;
}

function broken(file: string, problem: string): PlogError {
  return new PlogError(ExitCode.Usage, {
    message: `${file}: ${problem}.`,
    why: "A preset is sources, group, and optionally query, good and description.",
    tries: ["plog help presets"],
  });
}

export function findPreset(presets: readonly Preset[], name: string, retry: (n: string) => string) {
  const found = presets.find((p) => p.name === name);
  if (found) return found;
  const names = presets.map((p) => p.name);
  const guess = closest(name, names);
  throw new UsageError({
    message: `unknown preset ${name}${guess ? ` (did you mean ${guess}?)` : ""}.`,
    why: `Presets: ${names.join(", ")}.`,
    tries: [guess ? retry(guess) : "plog help presets"],
  });
}
