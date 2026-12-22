import { DEFAULT_SCOPES, getToken } from "../core/auth";
import {
  checkName,
  describeHome,
  envName,
  findProfile,
  type Home,
  logKeyOf,
  openHome,
  type Profiles,
  readProfiles,
  type StoredProfile,
  secretVariable,
  serviceAccountOf,
  writeProfiles,
} from "../core/config";
import { loadJwk, platformOf, reAdd, type ServiceAccount } from "../core/credentials";
import { ApiError, AuthError, ExitCode, PlogError, UsageError } from "../core/exit";
import { type JwkInput, readConnFile, readTextFile } from "../core/fromfile";
import { type Io, printJson, warn } from "../core/io";
import { parseJsonQuietly } from "../core/json";
import { jwkProblem } from "../core/jwt";
import { type LogKey, listSources, removeSourceCache, writeSourceCache } from "../core/logapi";
import type { RunContext } from "../help/spec";

/**
 * The result of checking one credential against the tenant, as conn add and conn validate
 * print it. `status` is what an agent reads; the rest are details.
 */
export type Check =
  | { status: "ok"; sources: string[] }
  | { status: "ok"; scope: string | null; expires_in: number | null }
  | { status: "refused" | "failed" | "incomplete"; error: string }
  | { status: "not checked" };

interface Checked {
  check: Check;
  error?: PlogError;
  sources?: string[];
}

const PLATFORM_EXAMPLE = "https://openam-<tenant>.id.forgerock.io";

function asCheck(e: unknown): Checked {
  if (e instanceof AuthError) return { check: { status: "refused", error: e.message }, error: e };
  if (e instanceof ApiError) return { check: { status: "failed", error: e.message }, error: e };
  if (e instanceof UsageError) {
    return { check: { status: "incomplete", error: e.message }, error: e };
  }
  throw e;
}

async function checkLogKey(
  io: Io,
  conn: string,
  platform: string,
  key: LogKey,
  verbose: boolean,
): Promise<Checked> {
  try {
    const sources = await listSources(io, { conn, platform, key, verbose });
    return { check: { status: "ok", sources }, sources };
  } catch (e) {
    return asCheck(e);
  }
}

async function checkServiceAccount(
  io: Io,
  conn: string,
  platform: string,
  sa: ServiceAccount,
  verbose: boolean,
): Promise<Checked> {
  try {
    const grant = await getToken(io, {
      conn,
      platform,
      saId: sa.id,
      jwk: sa.jwk,
      scopes: DEFAULT_SCOPES,
      verbose,
    });
    return { check: { status: "ok", scope: grant.scope, expires_in: grant.expires_in } };
  } catch (e) {
    return asCheck(e);
  }
}

/** The error to exit with when several checks failed: usage before auth before API. */
/**
 * conn validate's error for a refused credential. The shared one ends in "try: plog conn validate
 * <name>", the command just run; this one says where the secret came from and how to swap it.
 */
function refusedHere(
  r: Checked,
  name: string,
  p: StoredProfile,
  what: string,
  from: string | undefined,
  retry: string,
): Checked {
  const circular = `plog conn validate ${name}`;
  if (!r.error?.tries.includes(circular)) return r;
  const fromFile = from === "file";
  const came = `${what} came from ${fromFile ? `profile ${name}` : from}.`;
  const tries = [...r.error.tries.filter((t) => t !== circular), retry];
  if (fromFile) tries.push(`plog conn delete ${name} --force`, reAdd(name, p, ""));
  const error = new PlogError(r.error.exitCode, {
    message: r.error.message,
    why: r.error.why ? `${r.error.why} ${came}` : came,
    tries,
  });
  return { ...r, error };
}

function worst(results: ReadonlyArray<Checked | undefined>): PlogError | undefined {
  const errors = results.flatMap((r) => (r?.error ? [r.error] : []));
  return errors.sort((a, b) => a.exitCode - b.exitCode)[0];
}

// ---- conn add ---------------------------------------------------------------------------------

interface AddOptions {
  platform?: string;
  logApiKey?: string;
  logApiSecret?: string;
  saId?: string;
  saJwkFile?: string;
  saJwk?: string;
  description?: string;
  fromFile?: string;
  validate?: boolean;
}

/** The tenant's base URL: https, no path. A wrong form is refused with the fixed one. */
export function normalizePlatform(input: string, name: string): string {
  const raw = input.trim();
  const retry = (url: string) => `plog conn add ${name} --platform ${url} …`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UsageError({
      message: `--platform ${raw} isn't a URL.`,
      why: `It is the tenant's base URL, such as ${PLATFORM_EXAMPLE}.`,
      tries: [retry(`https://${raw.replace(/^\/+/, "").replace(/\/.*$/, "")}`)],
    });
  }
  if (url.protocol !== "https:") {
    throw new UsageError({
      message: `--platform must use https:// (got ${url.protocol}//).`,
      why: "Credentials are sent to it.",
      tries: [retry(`https://${url.host}`)],
    });
  }
  if (url.username || url.password) {
    throw new UsageError({
      message: "--platform must not carry a user name or password.",
      tries: [retry(`https://${url.host}`)],
    });
  }
  if (url.pathname.replace(/\/+$/, "") || url.search || url.hash) {
    throw new UsageError({
      message: `--platform takes the tenant's base URL, without a path: ${url.origin}`,
      why: "plog adds /monitoring/logs and /am/oauth2/access_token itself.",
      tries: [retry(url.origin)],
    });
  }
  return url.origin;
}

function refuseTaken(profiles: Profiles, name: string, home: Home): void {
  if (Object.hasOwn(profiles, name)) {
    throw new UsageError({
      message: `profile ${name} already exists.`,
      why: "conn add never overwrites a profile: delete it first, then add it again.",
      tries: [`plog conn delete ${name} --force`, `plog conn show ${name}`],
    });
  }
  const clash = Object.keys(profiles).find((other) => envName(other) === envName(name));
  if (clash) {
    throw new UsageError({
      message: `profile name ${name} clashes with ${clash}.`,
      why: `Both would read their secrets from ${secretVariable(name, "LOG_API_SECRET")} and ${secretVariable(name, "SA_JWK")} (in ${home.file}).`,
      tries: [`plog conn show ${clash}`],
    });
  }
}

export async function runAdd(ctx: RunContext): Promise<ExitCode> {
  const { io, shared } = ctx;
  const verbose = shared.verbose;
  const name = ctx.args[0] as string;
  const o = ctx.opts as AddOptions;
  checkName(name);
  const home = openHome(shared, io);
  if (verbose) io.err(`home: ${describeHome(home)}\n`);
  const profiles = readProfiles(home, io);
  refuseTaken(profiles, name, home);

  const file = o.fromFile ? readConnFile(o.fromFile, io) : {};
  const platformGiven = o.platform ?? file.platform;
  if (!platformGiven) {
    throw new UsageError({
      message: "conn add needs --platform, the tenant's base URL.",
      tries: [
        `plog conn add ${name} --platform ${PLATFORM_EXAMPLE} --log-api-key <key-id> --log-api-secret <secret>`,
      ],
    });
  }
  const platform = normalizePlatform(platformGiven, name);
  const stored: StoredProfile = { platform };
  const description = o.description ?? file.description;
  if (description) stored.description = description;

  // The log key: its secret from the options or the file (saved), or else the variable (not saved).
  const keyId = o.logApiKey ?? file.log_api_key;
  const keySecret = o.logApiSecret ?? file.log_api_secret;
  const logVar = secretVariable(name, "LOG_API_SECRET");
  let logKey: LogKey | undefined;
  if (keySecret && !keyId) {
    throw new UsageError({
      message: "a log API secret was given without its key id.",
      tries: [`plog conn add ${name} --platform ${platform} --log-api-key <key-id> …`],
    });
  }
  if (keyId) {
    const secret = keySecret ?? io.env[logVar];
    if (!secret) {
      throw new UsageError({
        message: `log API key ${keyId} has no secret.`,
        why: `Give --log-api-secret, or set ${logVar} (then the secret isn't saved in the profile).`,
        tries: [
          `plog conn add ${name} --platform ${platform} --log-api-key ${keyId} --log-api-secret <secret>`,
          `${logVar}=<secret> plog conn add ${name} --platform ${platform} --log-api-key ${keyId}`,
        ],
      });
    }
    if (keySecret && io.env[logVar] && io.env[logVar] !== keySecret) {
      warn(io, `${logVar} is set, so later commands use it instead of the secret saved now.`);
    }
    logKey = { id: keyId, secret };
    stored.log_api_key = keyId;
    if (keySecret) stored.log_api_secret = keySecret;
  }

  // The service account: its key from an option or the file (saved), or else the variable.
  if (o.saJwkFile && o.saJwk) {
    throw new UsageError({
      message: "give --sa-jwk-file or --sa-jwk, not both.",
      tries: [`plog conn add ${name} --platform ${platform} --sa-id <sa-id> --sa-jwk-file <path>`],
    });
  }
  const jwkGiven: JwkInput | undefined = o.saJwkFile
    ? {
        value: readTextFile(o.saJwkFile, io, "the key file", "--sa-jwk-file"),
        origin: `--sa-jwk-file ${o.saJwkFile}`,
      }
    : o.saJwk
      ? { value: o.saJwk, origin: "--sa-jwk" }
      : file.sa_jwk;
  const saId = o.saId ?? file.sa_id;
  const saVar = secretVariable(name, "SA_JWK");
  let sa: ServiceAccount | undefined;
  if (jwkGiven && !saId) {
    throw new UsageError({
      message: "a service-account key was given without the account's id.",
      tries: [`plog conn add ${name} --platform ${platform} --sa-id <sa-id> …`],
    });
  }
  if (saId) {
    const fromVar = io.env[saVar];
    const input = jwkGiven ?? (fromVar ? { value: fromVar, origin: saVar } : undefined);
    if (!input) {
      throw new UsageError({
        message: `service account ${saId} has no key.`,
        why: `Give --sa-jwk-file (or --sa-jwk), or set ${saVar} (then the key isn't saved in the profile).`,
        tries: [
          `plog conn add ${name} --platform ${platform} --sa-id ${saId} --sa-jwk-file ./sa-key.json`,
        ],
      });
    }
    const jwk = await loadJwk(input);
    if (jwkGiven && fromVar) {
      warn(io, `${saVar} is set, so later commands use it instead of the key saved now.`);
    }
    sa = { id: saId, jwk };
    stored.sa_id = saId;
    if (jwkGiven) stored.sa_jwk = jwk;
  }

  if (!logKey && !sa) {
    throw new UsageError({
      message: "a profile needs a log API key, a service account, or both.",
      why: "search and tail read logs with the log key; token needs the service account.",
      tries: [
        `plog conn add ${name} --platform ${platform} --log-api-key <key-id> --log-api-secret <secret>`,
        `plog conn add ${name} --platform ${platform} --sa-id <sa-id> --sa-jwk-file ./sa-key.json`,
      ],
    });
  }

  const summary = {
    command: "conn add",
    conn: name,
    saved: false,
    platform,
    description: description ?? null,
    log_key: null as Check | null,
    service_account: null as Check | null,
    file: home.file,
  };
  let sources: string[] | undefined;
  if (o.validate === false) {
    if (logKey) summary.log_key = { status: "not checked" };
    if (sa) summary.service_account = { status: "not checked" };
  } else {
    const lk = logKey ? await checkLogKey(io, name, platform, logKey, verbose) : undefined;
    const sc = sa ? await checkServiceAccount(io, name, platform, sa, verbose) : undefined;
    summary.log_key = lk?.check ?? null;
    summary.service_account = sc?.check ?? null;
    sources = lk?.sources;
    const failure = worst([lk, sc]);
    if (failure) {
      printJson(io, summary);
      throw new PlogError(failure.exitCode, {
        message: `${failure.message.replace(/\.$/, "")}; profile ${name} was not saved.`,
        why: `${failure.why ? `${failure.why} ` : ""}To save it without checking, add --no-validate.`,
        tries: [`plog conn add ${name} … --no-validate`],
      });
    }
  }

  profiles[name] = stored;
  writeProfiles(home, profiles);
  if (sources) writeSourceCache(io, home, name, sources, verbose);
  else removeSourceCache(home, name);
  summary.saved = true;
  printJson(io, summary);
  return ExitCode.Done;
}

// ---- conn list --------------------------------------------------------------------------------

/** Where a secret comes from, in words for -v. */
function fromWords(from: string | undefined, variable: string): string {
  if (from === "file") return "the profile file";
  return from ?? `nowhere (set ${variable})`;
}

export async function runList(ctx: RunContext): Promise<ExitCode> {
  const { io, shared } = ctx;
  const home = openHome(shared, io);
  if (shared.verbose) io.err(`home: ${describeHome(home)}\n`);
  const profiles = readProfiles(home, io);
  const rows = Object.keys(profiles)
    .sort()
    .map((name) => {
      const p = profiles[name] as StoredProfile;
      const lk = logKeyOf(name, p, io.env);
      const sa = serviceAccountOf(name, p, io.env);
      const missing: string[] = [];
      if (lk && lk.secret.value === undefined) missing.push(lk.secret.variable);
      if (sa && sa.jwk.value === undefined) missing.push(sa.jwk.variable);
      if (shared.verbose) {
        const parts = [
          lk
            ? `log API secret from ${fromWords(lk.secret.from, lk.secret.variable)}`
            : "no log key",
          sa
            ? `service-account key from ${fromWords(sa.jwk.from, sa.jwk.variable)}`
            : "no service account",
        ];
        io.err(`${name}: ${parts.join("; ")}\n`);
      }
      return {
        name,
        platform: platformOf(p),
        description: p.description ?? null,
        log_key: Boolean(lk && lk.secret.value !== undefined),
        service_account: Boolean(sa && sa.jwk.value !== undefined),
        missing,
      };
    });
  printJson(io, { command: "conn list", home: home.dir, profiles: rows });
  return ExitCode.Done;
}

// ---- conn show --------------------------------------------------------------------------------

/** The key's id (kid) and any problem with it, without parsing errors that quote the key. */
function describeJwk(
  value: Record<string, unknown> | string | undefined,
  from: string | undefined,
): { key_id: string | null; problem: string | null } {
  if (value === undefined) return { key_id: null, problem: null };
  let jwk: unknown = value;
  if (typeof value === "string") {
    const parsed = parseJsonQuietly(value);
    if (!parsed.ok) return { key_id: null, problem: `${from} ${parsed.problem}` };
    jwk = parsed.value;
  }
  const problem = jwkProblem(jwk);
  const kid = (jwk as Record<string, unknown> | null)?.kid;
  return {
    key_id: typeof kid === "string" ? kid : null,
    problem: problem ? `the key from ${from === "file" ? "the profile" : from} ${problem}` : null,
  };
}

export async function runShow(ctx: RunContext): Promise<ExitCode> {
  const { io, shared } = ctx;
  const name = ctx.args[0] as string;
  const home = openHome(shared, io);
  if (shared.verbose) io.err(`home: ${describeHome(home)}\n`);
  const p = findProfile(readProfiles(home, io), name, home, "plog conn show");
  const lk = logKeyOf(name, p, io.env);
  const sa = serviceAccountOf(name, p, io.env);
  printJson(io, {
    command: "conn show",
    conn: name,
    platform: platformOf(p),
    description: p.description ?? null,
    log_key: lk
      ? {
          id: lk.id,
          secret_from: lk.secret.from ?? null,
          variable: lk.secret.variable,
          problem: lk.secret.value === undefined ? `no secret: set ${lk.secret.variable}` : null,
        }
      : null,
    service_account: sa
      ? {
          id: sa.id,
          key_from: sa.jwk.from ?? null,
          variable: sa.jwk.variable,
          ...(sa.jwk.value === undefined
            ? { key_id: null, problem: `no key: set ${sa.jwk.variable}` }
            : describeJwk(sa.jwk.value, sa.jwk.from)),
        }
      : null,
    file: home.file,
  });
  return ExitCode.Done;
}

// ---- conn validate ----------------------------------------------------------------------------

export async function runValidate(ctx: RunContext): Promise<ExitCode> {
  const { io, shared } = ctx;
  const verbose = shared.verbose;
  const name = ctx.args[0] as string;
  const home = openHome(shared, io);
  if (verbose) io.err(`home: ${describeHome(home)}\n`);
  const p = findProfile(readProfiles(home, io), name, home, "plog conn validate");
  const platform = platformOf(p);
  const lk = logKeyOf(name, p, io.env);
  const sa = serviceAccountOf(name, p, io.env);
  if (!lk && !sa) {
    throw new UsageError({
      message: `profile ${name} has no credentials to check.`,
      why: `${home.file} was edited by hand: a profile holds a log API key, a service account, or both.`,
      tries: [`plog conn delete ${name} --force`],
    });
  }

  let logResult: Checked | undefined;
  if (lk) {
    if (verbose) io.err(`log API secret from ${fromWords(lk.secret.from, lk.secret.variable)}\n`);
    logResult =
      lk.secret.value === undefined
        ? asCheck(
            new UsageError({
              message: `no secret: it isn't saved in the profile and ${lk.secret.variable} isn't set.`,
              tries: [`${lk.secret.variable}=<secret> plog conn validate ${name}`],
            }),
          )
        : refusedHere(
            await checkLogKey(io, name, platform, { id: lk.id, secret: lk.secret.value }, verbose),
            name,
            p,
            "The secret",
            lk.secret.from,
            `${lk.secret.variable}=<secret> plog conn validate ${name}`,
          );
    if (logResult.sources) writeSourceCache(io, home, name, logResult.sources, verbose);
  }
  let saResult: Checked | undefined;
  if (sa) {
    if (verbose) io.err(`service-account key from ${fromWords(sa.jwk.from, sa.jwk.variable)}\n`);
    const { value, from, variable } = sa.jwk;
    if (value === undefined) {
      saResult = asCheck(
        new UsageError({
          message: `no key: it isn't saved in the profile and ${variable} isn't set.`,
          tries: [`${variable}="$(cat ./sa-key.json)" plog conn validate ${name}`],
        }),
      );
    } else {
      try {
        const jwk = await loadJwk({
          value,
          origin: from === "file" ? `profile ${name}` : variable,
        });
        saResult = refusedHere(
          await checkServiceAccount(io, name, platform, { id: sa.id, jwk }, verbose),
          name,
          p,
          "The key",
          from,
          `${variable}="$(cat ./sa-key.json)" plog conn validate ${name}`,
        );
      } catch (e) {
        saResult = asCheck(e);
      }
    }
  }

  const failure = worst([logResult, saResult]);
  printJson(io, {
    command: "conn validate",
    conn: name,
    ok: !failure,
    platform,
    log_key: logResult?.check ?? null,
    service_account: saResult?.check ?? null,
  });
  if (failure) throw failure;
  return ExitCode.Done;
}

// ---- conn delete ------------------------------------------------------------------------------

export async function runDelete(ctx: RunContext): Promise<ExitCode> {
  const { io, shared } = ctx;
  const name = ctx.args[0] as string;
  const force = ctx.opts.force === true;
  const home = openHome(shared, io);
  if (shared.verbose) io.err(`home: ${describeHome(home)}\n`);
  const profiles = readProfiles(home, io);
  const p = findProfile(profiles, name, home, "plog conn delete");

  if (!force) {
    if (!io.stdinIsTTY) {
      throw new UsageError({
        message: `plog conn delete asks before deleting, and stdin isn't a terminal.`,
        why: "plog never waits for an answer that can't come (an agent, a script). Add --force to delete without asking.",
        tries: [`plog conn delete ${name} --force`],
      });
    }
    const answer = await io.ask(`Delete profile ${name} (${platformOf(p)})? [y/N] `);
    if (!/^\s*y(es)?\s*$/i.test(answer)) {
      printJson(io, { command: "conn delete", conn: name, deleted: false, file: home.file });
      io.err("not deleted.\n");
      return ExitCode.Failure;
    }
  }
  delete profiles[name];
  writeProfiles(home, profiles);
  removeSourceCache(home, name);
  printJson(io, { command: "conn delete", conn: name, deleted: true, file: home.file });
  return ExitCode.Done;
}
