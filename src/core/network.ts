import http from "node:http";
import { connect } from "node:net";

/**
 * How plog's requests reach the network: Node's fetch, or Bun's in the single programs, made to
 * act alike (ADR 0031): both go through HTTPS_PROXY where they can, and name the same reasons.
 */

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = typeof globalThis.fetch;

export interface Network {
  fetch: Fetch;
  /** Whether a proxy named in HTTPS_PROXY is used; an older Node can't by itself. */
  usesProxy: boolean;
}

/** The variable that names a proxy for https addresses, which every tenant's is. */
export function proxyVariable(env: Env): string | undefined {
  return ["https_proxy", "HTTPS_PROXY"].find((name) => env[name]);
}

export function systemNetwork(env: Env): Network {
  if (process.versions.bun !== undefined) {
    return {
      fetch: clearErrors((input, init) => globalThis.fetch(input, init), env),
      usesProxy: true,
    };
  }
  return nodeNetwork(
    env,
    // Node 24.14 and later; @types/node follows the oldest Node plog runs on.
    (http as { setGlobalProxyFromEnv?: (env: Env) => unknown }).setGlobalProxyFromEnv,
    process.allowedNodeEnvironmentFlags.has("--use-env-proxy"),
  );
}

export function nodeNetwork(
  env: Env,
  turnOn: ((env: Env) => unknown) | undefined,
  knowsVariable: boolean,
): Network {
  // Set to 1, Node did it at its start (22.21 and later); set to anything else, it's a no.
  const asked = env.NODE_USE_ENV_PROXY;
  let pending = asked === undefined && proxyVariable(env) !== undefined ? turnOn : undefined;
  return {
    usesProxy: asked === undefined ? turnOn !== undefined : asked === "1" && knowsVariable,
    fetch: async (input, init) => {
      // At the first request, so a proxy address that is no URL fails that and not `plog --help`.
      pending?.(env);
      pending = undefined;
      return globalThis.fetch(input, init);
    },
  };
}

/** Bun's names for "no connection", whatever the reason was. */
const VAGUE = new Set(["ConnectionRefused", "FailedToOpenSocket"]);

/** Bun's fetch, failing the way Node's does: a TypeError with the system's code in its cause. */
export function clearErrors(
  fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  env: Env,
  why: (host: string, port: number) => Promise<string | undefined> = connectionProblem,
): Fetch {
  return (async (input, init) => {
    try {
      return await fetch(input, init);
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      if (!(e instanceof Error) || typeof code !== "string") throw e; // a timeout has a number
      let clear = code;
      if (VAGUE.has(code)) {
        const url = new URL(input instanceof Request ? input.url : input);
        // Behind a proxy it is the proxy that can't be reached.
        clear =
          (proxyVariable(env) ? undefined : await why(url.hostname, Number(url.port) || 443)) ??
          "ECONNREFUSED";
      }
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error(e.message), { code: clear }),
      });
    }
  }) as Fetch;
}

/** Connects once, only to learn the system's own code for what is wrong. */
function connectionProblem(host: string, port: number): Promise<string | undefined> {
  return new Promise((done) => {
    const socket = connect({ host, port });
    const end = (code?: string) => {
      clearTimeout(timer);
      socket.destroy();
      done(code);
    };
    const timer = setTimeout(end, 5000, "ETIMEDOUT");
    socket.once("connect", () => end());
    socket.once("error", (e: NodeJS.ErrnoException) => end(e.code));
  });
}
