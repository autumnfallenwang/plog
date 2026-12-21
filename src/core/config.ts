import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ExitCode, PlogError, UsageError } from "./exit";
import { chooseHome, expandPath, type HomeChoice } from "./home";
import { type Io, type SharedValues, warn } from "./io";
import { isPlainObject, parseJsonQuietly } from "./json";
import { closest } from "./suggest";

/**
 * Connection profiles in plog's folder (ADR 0019): `connections.json`, owner-only, written whole
 * through a temporary file so a crash never leaves half a file. Field names are pctl's YAML keys.
 */

export const PROFILES_FILE = "connections.json";
const FORMAT = 1;

/** A profile as stored. Secrets may be left out and given by variable instead. */
export interface StoredProfile {
  platform: string;
  description?: string;
  log_api_key?: string;
  log_api_secret?: string;
  sa_id?: string;
  /** The service account's private key, as a JWK object. */
  sa_jwk?: Record<string, unknown>;
}

export type Profiles = Record<string, StoredProfile>;

export interface Home {
  /** Absolute folder. */
  dir: string;
  choice: HomeChoice;
  /** Absolute path of connections.json. */
  file: string;
}

export function openHome(shared: SharedValues, io: Io): Home {
  const choice = chooseHome(shared, io.env);
  const dir = expandPath(choice.dir, io);
  return { dir, choice, file: join(dir, PROFILES_FILE) };
}

/** "/home/u/.plog (from PLOG_HOME)", for -v. */
export function describeHome(home: Home): string {
  return `${home.dir} (${home.choice.from === "default" ? "the default" : `from ${home.choice.from}`})`;
}

function errorCode(e: unknown): string {
  return (e as NodeJS.ErrnoException)?.code ?? (e instanceof Error ? e.message : String(e));
}

export function readProfiles(home: Home, io: Io): Profiles {
  let text: string;
  try {
    text = readFileSync(home.file, "utf8");
  } catch (e) {
    if (errorCode(e) === "ENOENT") return {};
    throw new PlogError(ExitCode.Failure, {
      message: `can't read ${home.file} (${errorCode(e)}).`,
    });
  }
  warnIfOpen(home.file, io);
  const parsed = parseJsonQuietly(text);
  if (!parsed.ok) throw damaged(home, parsed.problem);
  const data = parsed.value;
  if (!isPlainObject(data) || !isPlainObject(data.profiles)) {
    throw damaged(home, 'has no "profiles" object');
  }
  if (data.version !== FORMAT) {
    const newer = typeof data.version === "number" && data.version > FORMAT;
    throw damaged(
      home,
      newer
        ? `was written by a newer plog (format ${data.version})`
        : "has no known format version",
    );
  }
  const profiles: Profiles = {};
  for (const [name, p] of Object.entries(data.profiles)) {
    const problem = storedProblem(p);
    if (problem) throw damaged(home, `has a damaged profile ${name}: ${problem}`);
    profiles[name] = p as StoredProfile;
  }
  return profiles;
}

function storedProblem(p: unknown): string | undefined {
  if (!isPlainObject(p)) return "not an object";
  if (typeof p.platform !== "string") return "no platform";
  for (const key of ["description", "log_api_key", "log_api_secret", "sa_id"]) {
    if (p[key] !== undefined && typeof p[key] !== "string") return `${key} isn't text`;
  }
  if (p.sa_jwk !== undefined && !isPlainObject(p.sa_jwk)) return "sa_jwk isn't a JSON object";
  return undefined;
}

function damaged(home: Home, problem: string): PlogError {
  return new PlogError(ExitCode.Failure, {
    message: `${home.file} ${problem}.`,
    why: "plog won't guess at a damaged profile file: fix it, or move it away and add the profiles again (plog conn add).",
  });
}

/** Secrets sit in this file: warn if other users can read it (POSIX only). */
function warnIfOpen(file: string, io: Io): void {
  if (process.platform === "win32") return;
  try {
    if ((statSync(file).mode & 0o077) !== 0) {
      warn(io, `${file} can be read by other users; it holds secrets. Fix: chmod 600 ${file}`);
    }
  } catch {
    // unreadable stat: the read itself reports problems
  }
}

export function writeProfiles(home: Home, profiles: Profiles): void {
  const sorted: Profiles = {};
  for (const name of Object.keys(profiles).sort()) sorted[name] = profiles[name] as StoredProfile;
  const text = `${JSON.stringify({ version: FORMAT, profiles: sorted }, null, 2)}\n`;
  const tmp = `${home.file}.${process.pid}.tmp`;
  try {
    mkdirSync(home.dir, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, text, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, home.file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw new PlogError(ExitCode.Failure, {
      message: `can't write ${home.file} (${errorCode(e)}).`,
      why: "Nothing was changed.",
    });
  }
}

// ---- names and secret variables -------------------------------------------------------------

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function checkName(name: string): void {
  if (NAME.test(name)) return;
  const fixed = name.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^[-_]+/, "");
  throw new UsageError({
    message: `'${name}' can't be a profile name.`,
    why: "Names use letters, digits, - and _ (starting with a letter or digit, at most 64), so each maps to a PLOG_<NAME>_… variable.",
    tries: fixed && NAME.test(fixed) ? [`plog conn add ${fixed} …`] : ["plog conn add dev …"],
  });
}

/** Profile `my-dev` → `MY_DEV`, the middle of its secret variables (ADR 0019). */
export function envName(name: string): string {
  return name.toUpperCase().replaceAll("-", "_");
}

export type SecretKind = "LOG_API_SECRET" | "SA_JWK";

export function secretVariable(name: string, kind: SecretKind): string {
  return `PLOG_${envName(name)}_${kind}`;
}

// ---- looking profiles up ----------------------------------------------------------------------

export function findProfile(
  profiles: Profiles,
  name: string,
  home: Home,
  command: string,
): StoredProfile {
  if (Object.hasOwn(profiles, name)) return profiles[name] as StoredProfile;
  const names = Object.keys(profiles).sort();
  const guess = closest(name, names);
  throw new UsageError({
    message: `no profile '${name}'${guess ? ` (did you mean ${guess}?)` : ""}.`,
    why: names.length
      ? `Profiles in ${home.file}: ${names.join(", ")}.`
      : `There are no profiles in ${home.file} yet.`,
    tries: guess
      ? [`${command} ${guess}`, "plog conn list"]
      : names.length
        ? ["plog conn list"]
        : [
            "plog conn add dev --platform https://openam-<tenant>.id.forgerock.io --log-api-key <key-id> --log-api-secret <secret>",
          ],
  });
}

/** Where a secret comes from: the profile file, a variable, or nowhere. */
export interface Secret<T> {
  value: T | undefined;
  /** `file`, the variable's name, or undefined when it's missing. */
  from: string | undefined;
  /** The variable that would give it. */
  variable: string;
}

export interface LogKeyRef {
  id: string;
  secret: Secret<string>;
}

export interface ServiceAccountRef {
  id: string;
  /** From the file: a JWK object. From the variable: its JSON text, parsed when needed. */
  jwk: Secret<Record<string, unknown> | string>;
}

/** A variable that is set is used instead of the file's value (ADR 0019). */
function secret<T>(
  name: string,
  kind: SecretKind,
  fromFile: T | undefined,
  env: Io["env"],
): Secret<T | string> {
  const variable = secretVariable(name, kind);
  const fromEnv = env[variable];
  if (fromEnv) return { value: fromEnv, from: variable, variable };
  if (fromFile !== undefined) return { value: fromFile, from: "file", variable };
  return { value: undefined, from: undefined, variable };
}

export function logKeyOf(name: string, p: StoredProfile, env: Io["env"]): LogKeyRef | undefined {
  if (!p.log_api_key) return undefined;
  return { id: p.log_api_key, secret: secret(name, "LOG_API_SECRET", p.log_api_secret, env) };
}

export function serviceAccountOf(
  name: string,
  p: StoredProfile,
  env: Io["env"],
): ServiceAccountRef | undefined {
  if (!p.sa_id) return undefined;
  return { id: p.sa_id, jwk: secret(name, "SA_JWK", p.sa_jwk, env) };
}
