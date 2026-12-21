import { randomUUID } from "node:crypto";
import { ApiError, AuthError } from "./exit";
import { send } from "./http";
import type { Io } from "./io";
import { isPlainObject } from "./json";
import { signRs256 } from "./jwt";

/**
 * The service-account token grant (pctl's, first-hand): a JWT signed with the account's key,
 * exchanged at the tenant's AM token endpoint. This POST is the only non-GET request plog makes
 * (ADR 0003).
 */

export const DEFAULT_SCOPES = "fr:am:* fr:idm:*";
/** How long the signed assertion is valid: under the 15 minutes the tenant allows (pctl's value). */
export const ASSERTION_SECONDS = 899;

export interface TokenGrant {
  access_token: string;
  token_type: string;
  /** What the tenant granted, if it says. */
  scope: string | null;
  expires_in: number | null;
}

export function tokenEndpoint(platform: string): string {
  return `${platform}/am/oauth2/access_token`;
}

export interface TokenRequest {
  /** Profile name, for messages. */
  conn: string;
  platform: string;
  saId: string;
  jwk: Record<string, unknown>;
  scopes: string;
  verbose: boolean;
}

export async function getToken(io: Io, req: TokenRequest): Promise<TokenGrant> {
  const aud = tokenEndpoint(req.platform);
  const now = Math.floor(io.now().getTime() / 1000);
  const assertion = await signRs256(
    { iss: req.saId, sub: req.saId, aud, exp: now + ASSERTION_SECONDS, jti: randomUUID() },
    req.jwk,
  );
  const reply = await send(
    io,
    {
      method: "POST",
      url: aud,
      form: {
        client_id: "service-account",
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
        scope: req.scopes,
      },
    },
    { verbose: req.verbose, what: "a service-account token" },
  );

  const body = isPlainObject(reply.json) ? reply.json : {};
  if (reply.status === 200 && typeof body.access_token === "string") {
    return {
      access_token: body.access_token,
      token_type: typeof body.token_type === "string" ? body.token_type : "Bearer",
      scope: typeof body.scope === "string" ? body.scope : null,
      expires_in: typeof body.expires_in === "number" ? body.expires_in : null,
    };
  }
  const error = typeof body.error === "string" ? body.error : undefined;
  const detail = typeof body.error_description === "string" ? body.error_description : undefined;
  if (error && reply.status >= 400 && reply.status < 500) {
    const said = `${error}${detail ? `: ${detail}` : ""}`;
    if (error === "invalid_scope") {
      throw new AuthError({
        message: `the tenant refused a scope for profile ${req.conn} (${said}).`,
        why: `Asked for: ${req.scopes}. The service account isn't allowed all of them.`,
        tries: [`plog token get ${req.conn}`, `plog token get ${req.conn} --scopes "fr:am:*"`],
      });
    }
    throw new AuthError({
      message: `the tenant refused the service account of profile ${req.conn} (${said}).`,
      why: "The account id or key is wrong, the account was deleted or disabled, or this machine's clock is off (the signed assertion carries the time).",
      tries: [`plog conn validate ${req.conn}`],
    });
  }
  if (reply.status === 401 || reply.status === 403) {
    throw new AuthError({
      message: `the tenant refused the service account of profile ${req.conn} (HTTP ${reply.status}).`,
      tries: [`plog conn validate ${req.conn}`],
    });
  }
  throw new ApiError({
    message: `unexpected answer from ${new URL(aud).host} for a service-account token (HTTP ${reply.status}${reply.json === undefined ? ", not JSON" : ""}).`,
    why: "Check the platform URL: it must be the tenant's base URL (plog conn show <name>).",
  });
}

/** Scopes asked for but not in the granted list. Wildcards are compared as written. */
export function missingScopes(asked: string, granted: string | null): string[] {
  if (granted === null) return [];
  const have = new Set(granted.split(/\s+/).filter(Boolean));
  return asked.split(/\s+/).filter((s) => s && !have.has(s));
}
