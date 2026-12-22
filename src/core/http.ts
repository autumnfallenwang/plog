import { VERSION } from "../version";
import { ApiError } from "./exit";
import type { Io } from "./io";
import { parseJsonQuietly } from "./json";
import { proxyVariable } from "./network";

/**
 * Every request plog makes goes through here: a 60 s timeout (the tenant's own limit), retries
 * with backoff for network errors, 429 and 5xx, and one line per request on stderr with -v.
 * Headers and bodies are never printed: they carry secrets. Only GET is used, plus the one POST
 * of the service-account token grant (ADR 0003).
 */

export interface HttpRequest {
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  /** application/x-www-form-urlencoded fields, for the token grant. */
  form?: Record<string, string>;
}

export interface HttpReply {
  status: number;
  headers: Headers;
  text: string;
  /** The body parsed as JSON, or undefined if it isn't JSON. */
  json: unknown;
}

/** Counted across a run, for the summary: every attempt, and every pause for the rate limit. */
export interface RequestStats {
  requests: number;
  rateLimitWaits: number;
}

export interface HttpOptions {
  verbose: boolean;
  /** What was being fetched, for messages: "the log source list". */
  what: string;
  /** Total attempts. Default 4 (the first try and three retries). */
  tries?: number;
  timeoutMs?: number;
  stats?: RequestStats;
}

export const REQUEST_TIMEOUT_MS = 60_000;
const MAX_WAIT_MS = 60_000;

function retryable(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

/**
 * 1 s, 2 s, 4 s, …; or what the tenant asks for, up to a minute: Retry-After, or for a 429 the
 * end of the rate-limit window (X-RateLimit-Reset, seconds since 1970). pctl waited a fixed
 * 4, 8, 16, 32 s on a 429 whatever the headers said.
 */
function waitMs(attempt: number, now: number, headers?: Headers, status?: number): number {
  const backoff = 1000 * 2 ** (attempt - 1);
  const after = headers?.get("retry-after");
  let ms = Number.NaN;
  if (after) {
    const seconds = Number(after);
    ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(after) - now;
  } else if (status === 429) {
    const reset = Number(headers?.get("x-ratelimit-reset"));
    if (Number.isFinite(reset) && reset > 0) ms = reset * 1000 - now + 1000;
  }
  if (Number.isFinite(ms) && ms > 0) return Math.min(Math.max(ms, backoff), MAX_WAIT_MS);
  return Math.min(backoff, MAX_WAIT_MS);
}

const BLOCKED = "the system doesn't let plog use the network";
const SANDBOX =
  "An agent's sandbox often blocks the network: allow it for plog, or run the command outside the sandbox.";
const NO_HOST = "host not found";
const TLS = "TLS error";

/** A short reason for a failed fetch, without the URL (it's printed separately). */
function networkReason(e: unknown): { reason: string; retry: boolean } {
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
    return { reason: "no answer within 60 s", retry: true };
  }
  let code: string | undefined;
  let text = "";
  let at = e as { code?: unknown; message?: unknown; cause?: unknown } | undefined;
  for (; at; at = at.cause as typeof at) {
    if (typeof at.code === "string") code ??= at.code; // undici also has numbers here
    text += ` ${at.message}`;
  }
  // Node: "Proxy response (403) !== 200 when HTTP Tunneling"; Bun: "Proxy refused to open a tunnel: 403 …".
  const refused = /\bproxy re(?:sponse|fused)\b[^\d]*(\d{3})\b/i.exec(text)?.[1];
  if (refused) return { reason: `the proxy refused: HTTP ${refused}`, retry: refused >= "500" };
  if (code === "ERR_PROXY_INVALID_CONFIG") {
    return { reason: "the proxy's address isn't a URL", retry: false };
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return { reason: NO_HOST, retry: code === "EAI_AGAIN" };
  }
  // What a sandbox without network gives a program that tries (Codex's: live).
  if (code === "EPERM" || code === "EACCES") {
    return { reason: `${BLOCKED} (${code})`, retry: false };
  }
  if (code?.startsWith("ERR_TLS") || code?.includes("CERT") || code?.startsWith("UNABLE_TO_")) {
    return { reason: `${TLS} (${code})`, retry: false };
  }
  return { reason: code ?? (e instanceof Error ? e.message : String(e)), retry: true };
}

/** What to do about it; undefined when trying again was all there was to do. */
function networkHint(io: Io, reason: string, host: string): string | undefined {
  if (reason.startsWith(TLS)) {
    return "This machine doesn't trust the certificate it got. Where a company inspects https traffic, set NODE_EXTRA_CA_CERTS to the company's CA file (PEM).";
  }
  if (reason.startsWith(BLOCKED)) return SANDBOX;
  const proxy = proxyVariable(io.env);
  if (proxy && io.usesProxy) {
    return `${proxy} is set, so plog goes through that proxy, except to hosts in NO_PROXY. Check that it runs and lets you reach ${host}; an agent's sandbox can be such a proxy, and needs the host allowed.`;
  }
  if (proxy) {
    return `${proxy} is set, but this Node (${process.version}) doesn't use it by itself: use Node 24.14 or later, or set NODE_USE_ENV_PROXY=1 on Node 22.21 or later. See: plog help config`;
  }
  const other = ["ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy"].find((v) => io.env[v]);
  if (other) {
    return `${other} is set, but only HTTPS_PROXY counts for https addresses: set that one if you need the proxy.`;
  }
  if (reason === NO_HOST) {
    return `Check the platform URL in the profile (plog conn show <name>) and your network. ${SANDBOX}`;
  }
  return undefined;
}

function show(url: string): string {
  const u = new URL(url);
  return `${u.origin}${u.pathname}`;
}

export async function send(io: Io, req: HttpRequest, options: HttpOptions): Promise<HttpReply> {
  const tries = options.tries ?? 4;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const host = new URL(req.url).host;
  let last = "";
  let network = false;
  for (let attempt = 1; attempt <= tries; attempt++) {
    if (options.verbose) io.err(`${req.method} ${show(req.url)}\n`);
    if (options.stats) options.stats.requests++;
    const started = performance.now();
    let res: Response;
    try {
      res = await io.fetch(req.url, {
        method: req.method,
        headers: {
          accept: "application/json",
          // So the tenant's own access logs can tell plog's requests from other readers'.
          "user-agent": `plog/${VERSION}`,
          ...(req.form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
          ...req.headers,
        },
        body: req.form ? new URLSearchParams(req.form).toString() : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const { reason, retry } = networkReason(e);
      last = reason;
      network = true;
      if (options.verbose) io.err(`  failed: ${reason}\n`);
      if (!retry) break;
      if (attempt < tries) await pause(io, attempt, options);
      continue;
    }
    const text = await res.text();
    const ms = Math.round(performance.now() - started);
    if (options.verbose) io.err(`  ${res.status} in ${ms} ms\n`);
    if (retryable(res.status)) {
      last = `HTTP ${res.status}`;
      network = false;
      if (attempt < tries) await pause(io, attempt, options, res.headers, res.status);
      continue;
    }
    const parsed = parseJsonQuietly(text);
    return {
      status: res.status,
      headers: res.headers,
      text,
      json: parsed.ok ? parsed.value : undefined,
    };
  }
  throw new ApiError({
    message: `couldn't get ${options.what} from ${host}: ${last.replace(/\.$/, "")}.`,
    why:
      (network ? networkHint(io, last, host) : undefined) ??
      `plog tried ${tries} times with backoff; the tenant or the network may be down, or other readers are using up the rate limit.`,
  });
}

async function pause(
  io: Io,
  attempt: number,
  options: HttpOptions,
  headers?: Headers,
  status?: number,
): Promise<void> {
  const ms = waitMs(attempt, io.now().getTime(), headers, status);
  if (status === 429 && options.stats) options.stats.rateLimitWaits++;
  if (options.verbose) {
    const why = status === 429 ? "rate limited: " : "";
    io.err(`  ${why}retrying in ${Math.round(ms / 100) / 10} s\n`);
  }
  await io.sleep(ms);
}
