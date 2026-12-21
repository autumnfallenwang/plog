import { generateKeyPairSync, type KeyObject, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TEST_NOW } from "../helpers";

/**
 * A fake PAIC tenant behind `fetch`: the log source list and the service-account token grant,
 * answering with the bodies in fixtures/paic/. It checks credentials and the signed assertion the
 * way the real endpoints do, and records every request so tests can assert plog only reads.
 */

export const PLATFORM = "https://tenant.example.com";
export const LOG_KEY_ID = "test-log-key-0001";
export const LOG_SECRET = "test-log-secret-value-0001";
export const SA_ID = "test-service-account-0001";
export const TOKEN_ENDPOINT = `${PLATFORM}/am/oauth2/access_token`;

/** A real RSA key pair, made once per test file, standing in for the service account's key. */
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const SA_JWK = { ...pair.privateKey.export({ format: "jwk" }), kid: "test-kid-1" } as Record<
  string,
  unknown
>;
export const SA_PUBLIC: KeyObject = pair.publicKey;
/** A second key the tenant doesn't know. */
export const OTHER_JWK = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
  format: "jwk",
}) as Record<string, unknown>;

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(import.meta.dirname, "paic", name), "utf8"));
}
export const SOURCES = fixture("sources.json").result as string[];

export interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  form: Record<string, string> | undefined;
}

export interface Failure {
  /** Path the failure applies to. */
  path: string;
  /** Answer with this status (and an empty JSON body)… */
  status?: number;
  /** …or fail the fetch with this error code, as Node's fetch does. */
  network?: string;
  /** A Retry-After header. */
  retryAfter?: string;
  /** How many requests fail; then the tenant answers normally. Default 1. */
  times?: number;
}

export interface TenantOptions {
  /** Scopes the service account may have. Default: AM and IDM. */
  allowedScopes?: readonly string[];
  /** For a scope it may not have: refuse the grant (AM's invalid_scope), or leave it out. */
  extraScopes?: "refuse" | "drop";
  /** Leave `scope` out of the token answer. */
  omitScope?: boolean;
  failures?: Failure[];
}

export interface FakeTenant {
  fetch: typeof globalThis.fetch;
  requests: Recorded[];
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function b64json(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

/** A JWT the tenant hands out. Its signature is a stand-in: nothing in plog verifies it. */
export function accessToken(claims: Record<string, unknown>): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${enc({ typ: "JWT", alg: "RS256", kid: "tenant-key" })}.${enc(claims)}.c2lnbmF0dXJl`;
}

/** Checks the assertion as AM does: signature by the account's key, iss/sub/aud, a short exp. */
function assertionProblem(assertion: string, now: number): string | undefined {
  const [h, c, s] = assertion.split(".");
  if (!h || !c || !s) return "not a JWT";
  const header = b64json(h);
  const claims = b64json(c);
  if (header.alg !== "RS256") return "alg";
  const ok = verify("sha256", Buffer.from(`${h}.${c}`), SA_PUBLIC, Buffer.from(s, "base64url"));
  if (!ok) return "signature";
  if (claims.iss !== SA_ID || claims.sub !== SA_ID) return "iss/sub";
  if (claims.aud !== TOKEN_ENDPOINT) return "aud";
  const exp = claims.exp as number;
  if (!(exp > now && exp <= now + 900)) return "exp";
  if (typeof claims.jti !== "string" || !claims.jti) return "jti";
  return undefined;
}

export function fakeTenant(options: TenantOptions = {}): FakeTenant {
  const allowed = new Set(options.allowedScopes ?? ["fr:am:*", "fr:idm:*"]);
  const failures = (options.failures ?? []).map((f) => ({ ...f, left: f.times ?? 1 }));
  const requests: Recorded[] = [];
  const now = Date.parse(TEST_NOW) / 1000;

  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const method = init?.method ?? "GET";
    const form =
      typeof init?.body === "string"
        ? Object.fromEntries(new URLSearchParams(init.body))
        : undefined;
    requests.push({ method, url: url.toString(), headers, form });

    const failure = failures.find((f) => f.left > 0 && f.path === url.pathname);
    if (failure) {
      failure.left--;
      if (failure.network) {
        throw new TypeError("fetch failed", { cause: { code: failure.network } });
      }
      return json(
        failure.status ?? 500,
        {},
        failure.retryAfter ? { "retry-after": failure.retryAfter } : {},
      );
    }
    if (url.origin !== PLATFORM) {
      throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });
    }

    if (method === "GET" && url.pathname === "/monitoring/logs/sources") {
      if (headers["x-api-key"] !== LOG_KEY_ID || headers["x-api-secret"] !== LOG_SECRET) {
        return json(401, fixture("log-key-refused.json"));
      }
      return json(200, fixture("sources.json"));
    }

    if (method === "POST" && url.pathname === "/am/oauth2/access_token") {
      if (
        form?.client_id !== "service-account" ||
        form.grant_type !== "urn:ietf:params:oauth:grant-type:jwt-bearer" ||
        assertionProblem(form.assertion ?? "", now)
      ) {
        return json(400, fixture("token-invalid-client.json"));
      }
      const asked = (form.scope ?? "").split(" ").filter(Boolean);
      const extra = asked.filter((s) => !allowed.has(s));
      if (extra.length && options.extraScopes !== "drop") {
        return json(400, {
          ...fixture("token-invalid-scope.json"),
          error_description: `Unknown/invalid scope(s): [${extra.join(", ")}]`,
        });
      }
      const granted = asked.filter((s) => allowed.has(s));
      const body: Record<string, unknown> = {
        ...fixture("token-granted.json"),
        access_token: accessToken({
          sub: SA_ID,
          iss: `${PLATFORM}:443/am/oauth2`,
          aud: "service-account",
          scope: granted,
          iat: now,
          exp: now + 899,
        }),
        scope: granted.join(" "),
      };
      if (options.omitScope) delete body.scope;
      return json(200, body);
    }
    return json(404, { code: 404, reason: "Not Found" });
  };
  return { fetch: fetch as typeof globalThis.fetch, requests };
}
