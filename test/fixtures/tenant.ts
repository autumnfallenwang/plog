import { generateKeyPairSync, type KeyObject, randomBytes, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TEST_NOW } from "../helpers";
import { compileFilter, type FakeEvent, FilterError, inSources } from "./logs";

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
  /** Stored events for /monitoring/logs, any order (served oldest first). */
  events?: readonly FakeEvent[];
  /** What each successive /monitoring/logs/tail call returns. */
  tail?: ReadonlyArray<readonly FakeEvent[]>;
  /** The most events a page holds (the real tenant: 1,000), to make paging cheap to test. */
  pageSize?: number;
  /**
   * Start each page with the last event of the one before, as the live tenant does at every page
   * edge (28 requests, two sources, two page sizes; ADR 0033). Default true; false: never.
   */
  repeatsAtEdges?: boolean;
  /** X-RateLimit-Remaining on the first answer; each request lowers it. Default 59. */
  remaining?: number;
  /** Answer /monitoring/logs with this exact body (for byte-for-byte checks). */
  logsBody?: string;
  /** The tenant's clock in ms (default: the tests' clock, standing still). */
  clock?: () => number;
  /** How long after its timestamp an event becomes searchable (ms); default at once. */
  storedAfter?: (e: FakeEvent) => number;
  /**
   * Put the last granted scope first, as the live tenant did: asked for
   * "fr:am:* fr:idm:* fr:idc:esv:read", it answered "fr:idc:esv:read fr:am:* fr:idm:*".
   */
  reorderScope?: boolean;
  failures?: Failure[];
}

export interface FakeTenant {
  fetch: typeof globalThis.fetch;
  requests: Recorded[];
  /** Every access token handed out, so tests can check none leaks where it shouldn't. */
  issued: string[];
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/** A log API answer, shaped as the live tenant's. */
function page(result: readonly FakeEvent[], cookie: string | null): Record<string, unknown> {
  return {
    result,
    resultCount: result.length,
    pagedResultsCookie: cookie,
    totalPagedResultsPolicy: "NONE",
    totalPagedResults: -1,
    remainingPagedResults: -1,
  };
}

function b64json(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

/**
 * A signed JWT, such as an ID token or another client's access token: what token decode and
 * token validate read. Its signature is a stand-in: nothing in plog verifies it.
 */
export function signedToken(claims: Record<string, unknown>): string {
  return `${b64({ typ: "JWT", alg: "RS256", kid: "tenant-key" })}.${b64(claims)}.c2lnbmF0dXJl`;
}

/**
 * An access token as the tenant hands one to a service account: encrypted (a JWE, five parts,
 * about 1,240 characters), as the live check found. The header values are made up; only the
 * shape and size were recorded.
 */
export function encryptedToken(): string {
  const part = (n: number) => randomBytes(n).toString("base64url");
  return [
    b64({ typ: "JWT", alg: "RSA-OAEP-256", enc: "A128CBC-HS256" }),
    part(256),
    part(16),
    part(580),
    part(16),
  ].join(".");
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
  const issued: string[] = [];
  let remaining = options.remaining ?? 59;
  let tailCalls = 0;
  const stored = [...(options.events ?? [])].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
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

    if (
      method === "GET" &&
      (url.pathname === "/monitoring/logs" || url.pathname === "/monitoring/logs/tail")
    ) {
      if (headers["x-api-key"] !== LOG_KEY_ID || headers["x-api-secret"] !== LOG_SECRET) {
        return json(401, fixture("log-key-refused.json"));
      }
      remaining = Math.max(remaining - 1, 0);
      const rl = {
        "x-ratelimit-limit": "60",
        "x-ratelimit-remaining": String(remaining),
        "x-ratelimit-reset": String(Math.floor(now) + 60),
      };
      const p = url.searchParams;
      const sources = (p.get("source") ?? "").split(",");
      if (sources.some((s) => !SOURCES.includes(s)))
        return json(400, { errors: ["Source not found"] }, rl);
      let pred: (e: FakeEvent) => boolean = () => true;
      const filter = p.get("_queryFilter");
      if (filter) {
        try {
          pred = compileFilter(filter);
        } catch (e) {
          if (e instanceof FilterError) return json(500, { errors: ["Internal server error"] }, rl);
          throw e;
        }
      }
      const txid = p.get("transactionId");
      const keep = (e: FakeEvent) =>
        inSources(e, sources) && pred(e) && (!txid || JSON.stringify(e.payload).includes(txid));
      if (url.pathname.endsWith("/tail")) {
        const batch = (options.tail?.[tailCalls++] ?? []).filter(keep);
        return json(200, page(batch, `tail-${tailCalls}`), rl);
      }
      const end = Date.parse(p.get("endTime") ?? new Date(now * 1000).toISOString());
      const begin = Date.parse(p.get("beginTime") ?? new Date(end - 86_400_000).toISOString());
      if (end - begin > 86_400_000) {
        const days = Math.round(((end - begin) / 86_400_000) * 100) / 100;
        return json(
          400,
          {
            errors: [
              `${days} days worth of data requested. Please limit the scope of your query to 24 hours.`,
            ],
          },
          rl,
        );
      }
      if (options.logsBody)
        return new Response(options.logsBody, {
          status: 200,
          headers: { "content-type": "application/json", ...rl },
        });
      const clockNow = options.clock?.() ?? now * 1000;
      const matching = stored.filter((e) => {
        const t = Date.parse(e.timestamp);
        const visible = t + (options.storedAfter?.(e) ?? 0) <= clockNow;
        return t >= begin && t < end && visible && keep(e);
      });
      const size = Math.min(Number(p.get("_pageSize") ?? 1000), options.pageSize ?? 1000);
      const cookie = p.get("_pagedResultsCookie");
      const offset = cookie ? Number(Buffer.from(cookie, "base64url").toString()) : 0;
      const slice = matching.slice(offset, offset + size);
      const more = offset + size < matching.length;
      const again = options.repeatsAtEdges !== false && size > 1 ? 1 : 0;
      const next = Buffer.from(String(offset + size - again)).toString("base64url");
      return json(200, page(slice, more ? next : null), rl);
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
          error_description: `Unsupported scope for service account: ${extra.join(" ")}`,
        });
      }
      const granted = asked.filter((s) => allowed.has(s));
      if (options.reorderScope && granted.length > 1) granted.unshift(granted.pop() as string);
      const token = encryptedToken();
      issued.push(token);
      const body: Record<string, unknown> = {
        ...fixture("token-granted.json"),
        access_token: token,
        scope: granted.join(" "),
      };
      if (options.omitScope) delete body.scope;
      return json(200, body);
    }
    return json(404, { code: 404, reason: "Not Found" });
  };
  return { fetch: fetch as typeof globalThis.fetch, requests, issued };
}
