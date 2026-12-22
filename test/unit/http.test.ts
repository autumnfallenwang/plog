import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/core/exit";
import { send } from "../../src/core/http";
import { VERSION } from "../../src/version";
import { fakeTenant, PLATFORM } from "../fixtures/tenant";
import { memoryIo } from "../helpers";

const SOURCES = `${PLATFORM}/monitoring/logs/sources`;

async function get(io: ReturnType<typeof memoryIo>, url = SOURCES) {
  return send(io, { method: "GET", url }, { verbose: true, what: "the log source list" });
}

describe("send (every request plog makes)", () => {
  it("waits as long as Retry-After asks, up to a minute", async () => {
    const tenant = fakeTenant({
      failures: [
        { path: "/monitoring/logs/sources", status: 429, retryAfter: "5" },
        { path: "/monitoring/logs/sources", status: 429, retryAfter: "600" },
      ],
    });
    const io = memoryIo({}, { fetch: tenant.fetch });
    const reply = await get(io);
    expect(reply.status).toBe(401); // no key: the request got through
    expect(io.waits).toEqual([5000, 60000]);
    expect(io.stderr).toMatch(/429 in \d+ ms\n {2}rate limited: retrying in 5 s/);
  });

  it("sends plog's User-Agent, so the tenant's access logs can tell plog apart", async () => {
    const tenant = fakeTenant();
    await get(memoryIo({}, { fetch: tenant.fetch }));
    expect(tenant.requests[0]?.headers["user-agent"]).toBe(`plog/${VERSION}`);
  });

  describe("behind a proxy (ADR 0031)", () => {
    const HTTPS_PROXY = "http://proxy.example.com:3128";
    const whyOf = async (env: Record<string, string>, usesProxy: boolean) => {
      const io = memoryIo(env, { fetch: fakeTenant().fetch, usesProxy });
      return (await get(io, "https://nowhere.example.com/x").catch((x) => x)).why as string;
    };

    it("says that it went through the proxy, or that this Node can't", async () => {
      expect(await whyOf({ HTTPS_PROXY }, true)).toMatch(
        /^HTTPS_PROXY is set, so plog goes through .*NO_PROXY.*reach nowhere\.example\.com/,
      );
      expect(await whyOf({ https_proxy: HTTPS_PROXY }, false)).toMatch(
        /^https_proxy is set, but this Node \(v[\d.]+\) doesn't .*Node 24\.14 .*NODE_USE_ENV_PROXY=1/,
      );
      expect(await whyOf({ ALL_PROXY: HTTPS_PROXY }, true)).toMatch(
        /^ALL_PROXY .*only HTTPS_PROXY/,
      );
      expect(await whyOf({}, true)).toMatch(/platform URL/);
    });

    it("doesn't mention it when the tenant itself answered", async () => {
      const busy = fakeTenant({
        failures: [{ path: "/monitoring/logs/sources", status: 503, times: 9 }],
      });
      const e = await get(memoryIo({ HTTPS_PROXY }, { fetch: busy.fetch })).catch((x) => x);
      expect(e.why).not.toMatch(/PROXY/);
    });

    it("copes with a number as an error's code, as Node gives behind a proxy", async () => {
      const fetch = async () => {
        const cause = Object.assign(new Error("Request was cancelled."), { code: 0 });
        throw new TypeError("fetch failed", { cause });
      };
      const e = await get(memoryIo({ HTTPS_PROXY }, { fetch })).catch((x) => x);
      expect(e.message).toMatch(/fetch failed\.$/);
      expect(e.why).toMatch(/^HTTPS_PROXY is set/);
    });

    it.each([
      // Node wraps it twice, and one of the wrappers has a number as its code.
      ["Node", "Proxy response (403) !== 200 when HTTP Tunneling", 403, 1],
      ["Bun", "Proxy refused to open a tunnel: 407 Proxy Authentication Required", 407, 1],
      ["a busy one", "Proxy response (503) !== 200 when HTTP Tunneling", 503, 4],
    ])("says that the proxy refused: %s", async (_, message, status, tries) => {
      let calls = 0;
      const fetch = async () => {
        calls++;
        const inner = Object.assign(new Error(message), { code: "UND_ERR_ABORTED" });
        const middle = Object.assign(new Error("Request was cancelled.", { cause: inner }), {
          code: 0,
        });
        throw new TypeError("fetch failed", { cause: middle });
      };
      const e = await get(memoryIo({ HTTPS_PROXY }, { fetch })).catch((x) => x);
      expect(e.message).toContain(`the proxy refused: HTTP ${status}`);
      expect(e.why).toMatch(/^HTTPS_PROXY is set/);
      expect(calls).toBe(tries);
    });
  });

  it("doesn't retry a host that doesn't exist, and says to check the platform", async () => {
    const tenant = fakeTenant();
    const io = memoryIo({}, { fetch: tenant.fetch });
    const e = await get(io, "https://nowhere.example.com/monitoring/logs/sources").catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.message).toBe(
      "couldn't get the log source list from nowhere.example.com: host not found.",
    );
    expect(e.why).toMatch(/platform URL/);
    expect(tenant.requests).toHaveLength(1);
    expect(io.waits).toEqual([]);
  });

  it("retries a request with no answer within the timeout", async () => {
    let calls = 0;
    const io = memoryIo(
      {},
      {
        fetch: async () => {
          calls++;
          throw new DOMException("The operation timed out.", "TimeoutError");
        },
      },
    );
    const e = await get(io).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.message).toMatch(/no answer within 60 s\.$/);
    expect(calls).toBe(4);
  });

  it("says that the network is blocked, as in an agent's sandbox, and doesn't retry", async () => {
    for (const code of ["EPERM", "EACCES"]) {
      const tenant = fakeTenant({
        failures: [{ path: "/monitoring/logs/sources", network: code }],
      });
      const io = memoryIo({}, { fetch: tenant.fetch });
      const e = await get(io).catch((x) => x);
      expect(e.message).toContain(`the system doesn't let plog use the network (${code})`);
      expect(e.why).toMatch(/sandbox often blocks the network: allow it for plog/);
      expect(e.why).not.toMatch(/tenant|rate limit/);
      expect(tenant.requests).toHaveLength(1);
    }
    // A sandbox that blocks name lookups looks like a wrong host name: say both.
    const lookup = fakeTenant({
      failures: [{ path: "/monitoring/logs/sources", network: "EAI_AGAIN", times: 9 }],
    });
    const e = await get(memoryIo({}, { fetch: lookup.fetch })).catch((x) => x);
    expect(e.message).toMatch(/host not found/);
    expect(e.why).toMatch(/platform URL.*sandbox/);
  });

  it.each([
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  ])("doesn't retry a TLS error, and says how to trust a company's CA: %s", async (network) => {
    const tenant = fakeTenant({
      failures: [{ path: "/monitoring/logs/sources", network }],
    });
    const io = memoryIo({}, { fetch: tenant.fetch });
    const e = await get(io).catch((x) => x);
    expect(e.message).toContain(`TLS error (${network})`);
    expect(e.why).toMatch(/NODE_EXTRA_CA_CERTS/);
    expect(tenant.requests).toHaveLength(1);
  });

  it("returns other statuses to the caller without retrying", async () => {
    const tenant = fakeTenant();
    const io = memoryIo({}, { fetch: tenant.fetch });
    const reply = await get(io, `${PLATFORM}/nothing-here`);
    expect(reply.status).toBe(404);
    expect(reply.json).toEqual({ code: 404, reason: "Not Found" });
    expect(tenant.requests).toHaveLength(1);
  });

  it("prints the URL without its query string with -v", async () => {
    const tenant = fakeTenant();
    const io = memoryIo({}, { fetch: tenant.fetch });
    await get(io, `${SOURCES}?_queryFilter=secret`);
    expect(io.stderr).toMatch(/^GET https:\/\/tenant\.example\.com\/monitoring\/logs\/sources\n/);
    expect(io.stderr).not.toContain("secret");
  });
});
