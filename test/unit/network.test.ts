import { afterEach, describe, expect, it, vi } from "vitest";
import { clearErrors, nodeNetwork } from "../../src/core/network";

/** Node's fetch and Bun's, made to act alike (ADR 0031). */

const HTTPS_PROXY = "http://proxy.example.com:3128";
const URL_ = "https://tenant.example.com/x";

describe("Node and HTTPS_PROXY", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("turns Node's own support on at the first request, once", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}"));
    const turnOn = vi.fn();
    const env = { HTTPS_PROXY };
    const network = nodeNetwork(env, turnOn, true);
    expect(network.usesProxy).toBe(true);
    expect(turnOn).not.toHaveBeenCalled();
    await network.fetch(URL_);
    await network.fetch(URL_);
    expect(turnOn).toHaveBeenCalledExactlyOnceWith(env);
  });

  it("leaves it alone without a proxy, or when NODE_USE_ENV_PROXY already decided", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}"));
    const turnOn = vi.fn();
    for (const env of [
      {},
      { HTTP_PROXY: HTTPS_PROXY },
      { HTTPS_PROXY, NODE_USE_ENV_PROXY: "1" },
      { HTTPS_PROXY, NODE_USE_ENV_PROXY: "0" },
    ]) {
      await nodeNetwork(env, turnOn, true).fetch(URL_);
    }
    expect(turnOn).not.toHaveBeenCalled();
  });

  it("knows whether the proxy is used", () => {
    const uses = (asked: string | undefined, turnOn: boolean, knows: boolean) =>
      nodeNetwork({ HTTPS_PROXY, NODE_USE_ENV_PROXY: asked }, turnOn ? vi.fn() : undefined, knows)
        .usesProxy;
    expect(uses(undefined, true, true)).toBe(true); // Node 24.14
    expect(uses("0", true, true)).toBe(false);
    expect(uses(undefined, false, true)).toBe(false); // Node 22.21
    expect(uses("1", false, true)).toBe(true);
    expect(uses("1", false, false)).toBe(false); // Node 22.12
  });

  it("a proxy address that is no URL fails the request, not plog's start", async () => {
    const bad = () => {
      throw Object.assign(new Error("Invalid URL"), { code: "ERR_PROXY_INVALID_CONFIG" });
    };
    const network = nodeNetwork({ HTTPS_PROXY: "garbage" }, bad, true);
    for (let i = 0; i < 2; i++) {
      await expect(network.fetch(URL_)).rejects.toMatchObject({ code: "ERR_PROXY_INVALID_CONFIG" });
    }
  });
});

describe("Bun's errors", () => {
  const failing = (code: unknown) => async () => {
    throw Object.assign(new Error("Unable to connect."), { code });
  };
  const causeOf = async (code: unknown, env = {}, why = vi.fn(async () => "ENOTFOUND")) => {
    const fetch = clearErrors(failing(code), env, why);
    const e = await fetch("https://tenant.example.com:8443/x").catch((x) => x);
    return { e, code: e.cause?.code, why };
  };

  it.each(["ConnectionRefused", "FailedToOpenSocket"])("%s: asks why", async (vague) => {
    const r = await causeOf(vague);
    expect(r.e).toBeInstanceOf(TypeError);
    expect(r.code).toBe("ENOTFOUND");
    expect(r.why).toHaveBeenCalledExactlyOnceWith("tenant.example.com", 8443);
  });

  it("doesn't ask about the tenant when it is the proxy that can't be reached", async () => {
    const r = await causeOf("ConnectionRefused", { HTTPS_PROXY });
    expect(r.code).toBe("ECONNREFUSED");
    expect(r.why).not.toHaveBeenCalled();
  });

  it("keeps a clear code, and a timeout as it is", async () => {
    expect((await causeOf("DEPTH_ZERO_SELF_SIGNED_CERT")).code).toBe("DEPTH_ZERO_SELF_SIGNED_CERT");
    const timeout = new DOMException("The operation timed out.", "TimeoutError");
    const fetch = clearErrors(async () => {
      throw timeout;
    }, {});
    await expect(fetch(URL_)).rejects.toBe(timeout);
  });

  it("asks the system itself: nothing listens on port 1", async () => {
    const fetch = clearErrors(failing("ConnectionRefused"), {});
    const e = await fetch("https://127.0.0.1:1/x").catch((x) => x);
    expect(e.cause.code).toMatch(/^E[A-Z]+$/);
  });
});
