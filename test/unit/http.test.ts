import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/core/exit";
import { send } from "../../src/core/http";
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
    expect(io.stderr).toMatch(/429 in \d+ ms\n {2}retrying in 5 s/);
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

  it("doesn't retry a TLS error", async () => {
    const tenant = fakeTenant({
      failures: [{ path: "/monitoring/logs/sources", network: "ERR_TLS_CERT_ALTNAME_INVALID" }],
    });
    const io = memoryIo({}, { fetch: tenant.fetch });
    const e = await get(io).catch((x) => x);
    expect(e.message).toMatch(/TLS error \(ERR_TLS_CERT_ALTNAME_INVALID\)/);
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
