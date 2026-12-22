import { DEFAULT_SCOPES, getToken, missingScopes } from "../core/auth";
import { describeHome, findProfile, openHome, readProfiles } from "../core/config";
import { needServiceAccount, platformOf } from "../core/credentials";
import { ExitCode, UsageError } from "../core/exit";
import { type Io, printJson, warn } from "../core/io";
import { claimTime, type DecodedJwt, decodeJwt } from "../core/jwt";
import type { RunContext } from "../help/spec";

/** An ISO time without milliseconds. */
function isoSeconds(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, "Z");
}

// ---- token get --------------------------------------------------------------------------------

export async function runGet(ctx: RunContext): Promise<ExitCode> {
  const { io, shared } = ctx;
  const name = ctx.args[0] as string;
  const format = (ctx.opts.format as string | undefined) ?? "token";
  const scopes = String(ctx.opts.scopes ?? DEFAULT_SCOPES)
    .split(/[\s,]+/)
    .filter(Boolean)
    .join(" ");
  if (!scopes) {
    throw new UsageError({
      message: "--scopes is empty.",
      why: `Leave it out for the default (${DEFAULT_SCOPES}), or list scopes separated by spaces.`,
      tries: [`plog token get ${name}`, `plog token get ${name} --scopes "${DEFAULT_SCOPES}"`],
    });
  }
  const home = openHome(shared, io);
  if (shared.verbose) io.err(`home: ${describeHome(home)}\n`);
  const p = findProfile(readProfiles(home, io), name, home, "plog token get");
  const sa = await needServiceAccount(name, p, io, "plog token get");
  const grant = await getToken(io, {
    conn: name,
    platform: platformOf(p),
    saId: sa.id,
    jwk: sa.jwk,
    scopes,
    verbose: shared.verbose,
  });
  const expiresAt =
    grant.expires_in === null ? null : isoSeconds(io.now().getTime() + grant.expires_in * 1000);
  const missing = missingScopes(scopes, grant.scope);
  if (missing.length) {
    warn(io, `not granted: ${missing.join(" ")} (granted: ${grant.scope}).`);
  }
  if (shared.verbose) {
    io.err(
      `granted: ${grant.scope ?? "(the tenant didn't say)"}; expires ${expiresAt ?? "(not said)"}\n`,
    );
  }
  if (format === "bearer") io.out(`Bearer ${grant.access_token}\n`);
  else if (format === "json") {
    printJson(io, {
      access_token: grant.access_token,
      token_type: grant.token_type,
      scope: grant.scope,
      missing_scopes: missing,
      expires_in: grant.expires_in,
      expires_at: expiresAt,
    });
  } else io.out(`${grant.access_token}\n`);
  return ExitCode.Done;
}

// ---- token decode / validate ------------------------------------------------------------------

async function readToken(io: Io, arg: string, command: string): Promise<DecodedJwt> {
  const input = arg === "-" ? await io.readStdin() : arg;
  const result = decodeJwt(input);
  if (result.ok) return result.jwt;
  if (result.encrypted) {
    throw new UsageError({
      message: `not a JWT: ${result.problem}.`,
      why: "A tenant can encrypt the access tokens it issues, plog token get's included: for those, plog token get -f json shows the scopes and expiry.",
      tries: ["plog token get <name> -f json"],
    });
  }
  if (!input.trim().includes(".")) {
    throw new UsageError({
      message: `not a JWT: ${result.problem}.`,
      why: "It looks like an opaque token: only the tenant can say what it holds.",
    });
  }
  throw new UsageError({
    message: `not a JWT: ${result.problem}.`,
    why: `${command} reads a JWT (header.claims.signature), such as an ID token. A token cut short when copied fails this way.`,
    tries: [`${command} - < ./token.txt`],
  });
}

export async function runDecode(ctx: RunContext): Promise<ExitCode> {
  const jwt = await readToken(ctx.io, ctx.args[0] as string, "plog token decode");
  printJson(ctx.io, {
    header: jwt.header,
    claims: jwt.claims,
    issued_at: claimTime(jwt.claims, "iat"),
    expires_at: claimTime(jwt.claims, "exp"),
  });
  return ExitCode.Done;
}

/** "3 min", "2 h 5 min", "4 days": how long, in words. */
export function span(seconds: number): string {
  const s = Math.abs(Math.round(seconds));
  if (s < 90) return `${s} s`;
  if (s < 90 * 60) return `${Math.round(s / 60)} min`;
  if (s < 48 * 3600) {
    const h = Math.floor(s / 3600);
    const m = Math.round((s % 3600) / 60);
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  return `${Math.round(s / 86400)} days`;
}

export async function runValidateToken(ctx: RunContext): Promise<ExitCode> {
  const { io } = ctx;
  const jwt = await readToken(io, ctx.args[0] as string, "plog token validate");
  const now = io.now().getTime() / 1000;
  const problems: string[] = [];
  if (jwt.header.alg === "none" || jwt.header.alg === undefined) {
    problems.push("unsigned (alg none or missing)");
  }
  const exp = jwt.claims.exp;
  let secondsLeft: number | null = null;
  if (typeof exp !== "number") {
    problems.push("no exp claim: its expiry can't be checked");
  } else {
    secondsLeft = Math.floor(exp - now);
    if (secondsLeft <= 0) problems.push(`expired ${span(secondsLeft)} ago`);
  }
  const nbf = jwt.claims.nbf;
  if (typeof nbf === "number" && nbf > now) {
    problems.push(`not valid until ${claimTime(jwt.claims, "nbf")} (${span(nbf - now)} from now)`);
  }
  printJson(io, {
    valid: problems.length === 0,
    problems,
    expires_at: claimTime(jwt.claims, "exp"),
    seconds_left: secondsLeft,
    issued_at: claimTime(jwt.claims, "iat"),
  });
  return ExitCode.Done;
}
