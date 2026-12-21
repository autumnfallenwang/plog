import { ApiError } from "./exit";
import type { Io } from "./io";
import { parseJsonQuietly } from "./json";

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

export interface HttpOptions {
  verbose: boolean;
  /** What was being fetched, for messages: "the log source list". */
  what: string;
  /** Total attempts. Default 4 (the first try and three retries). */
  tries?: number;
  timeoutMs?: number;
}

export const REQUEST_TIMEOUT_MS = 60_000;
const MAX_WAIT_MS = 60_000;

function retryable(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

/** 1 s, 2 s, 4 s, …; or what the tenant asks for in Retry-After, up to a minute. */
function waitMs(attempt: number, headers?: Headers): number {
  const backoff = 1000 * 2 ** (attempt - 1);
  const after = headers?.get("retry-after");
  if (after) {
    const seconds = Number(after);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(after) - Date.now();
    if (Number.isFinite(ms) && ms > 0) return Math.min(Math.max(ms, backoff), MAX_WAIT_MS);
  }
  return Math.min(backoff, MAX_WAIT_MS);
}

/** A short reason for a failed fetch, without the URL (it's printed separately). */
function networkReason(e: unknown): { reason: string; retry: boolean } {
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
    return { reason: "no answer within 60 s", retry: true };
  }
  const cause = e instanceof Error ? (e.cause as NodeJS.ErrnoException | undefined) : undefined;
  const code = cause?.code;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return { reason: "host not found", retry: code === "EAI_AGAIN" };
  }
  if (code?.startsWith("ERR_TLS") || code?.includes("CERT")) {
    return { reason: `TLS error (${code})`, retry: false };
  }
  return { reason: code ?? (e instanceof Error ? e.message : String(e)), retry: true };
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
  for (let attempt = 1; attempt <= tries; attempt++) {
    if (options.verbose) io.err(`${req.method} ${show(req.url)}\n`);
    const started = performance.now();
    let res: Response;
    try {
      res = await io.fetch(req.url, {
        method: req.method,
        headers: {
          accept: "application/json",
          ...(req.form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
          ...req.headers,
        },
        body: req.form ? new URLSearchParams(req.form).toString() : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const { reason, retry } = networkReason(e);
      last = reason;
      if (options.verbose) io.err(`  failed: ${reason}\n`);
      if (!retry) break;
      if (attempt < tries) await pause(io, attempt, undefined, options.verbose);
      continue;
    }
    const text = await res.text();
    const ms = Math.round(performance.now() - started);
    if (options.verbose) io.err(`  ${res.status} in ${ms} ms\n`);
    if (retryable(res.status)) {
      last = `HTTP ${res.status}`;
      if (attempt < tries) await pause(io, attempt, res.headers, options.verbose);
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
      last === "host not found"
        ? "Check the platform URL in the profile (plog conn show <name>) and your network."
        : `plog tried ${tries} times with backoff; the tenant or the network may be down, or other readers are using up the rate limit.`,
  });
}

async function pause(
  io: Io,
  attempt: number,
  headers: Headers | undefined,
  verbose: boolean,
): Promise<void> {
  const ms = waitMs(attempt, headers);
  if (verbose) io.err(`  retrying in ${Math.round(ms / 100) / 10} s\n`);
  await io.sleep(ms);
}
