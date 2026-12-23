import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILT_IN_NOISE } from "../../src/core/noise";
import {
  amAccess,
  amCore,
  envAccess,
  type FakeEvent,
  fragment,
  idmCore,
  series,
} from "../fixtures/logs";
import { fakeTenant, LOG_KEY_ID, LOG_SECRET, PLATFORM } from "../fixtures/tenant";
import { slashes } from "../helpers";
import { useHarness } from "./harness";

const h = useHarness();
const LOG = ["--log-api-key", LOG_KEY_ID, "--log-api-secret", LOG_SECRET];

async function addDev(): Promise<void> {
  const r = await h.plog(["conn", "add", "dev", "--platform", PLATFORM, ...LOG]);
  expect(r.code, r.err).toBe(0);
}

/** The events file of a run, as lines. */
function lines(file: string): string[] {
  const text = readFileSync(join(h.home, file), "utf8");
  return text === "" ? [] : text.trimEnd().split("\n");
}

/** The /monitoring/logs requests a run made, as their query parameters. */
function logRequests(tenant: ReturnType<typeof fakeTenant>): URLSearchParams[] {
  return tenant.requests
    .filter((q) => new URL(q.url).pathname === "/monitoring/logs")
    .map((q) => new URL(q.url).searchParams);
}

describe("search: the window (ADR 0007, ADR 0018; pctl traps 1 and the zone guess)", () => {
  it("has no default window", async () => {
    const r = await h.plog(["search", "dev", "-c", "am-core"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^error: search needs a time window\.\n/);
    expect(r.err).toContain("try:  plog search dev -c am-core --since 30m");
    expect(r.tenant.requests).toHaveLength(0);
  });

  it("refuses --since together with --from/--to instead of picking one (pctl's --days won)", async () => {
    const r = await h.plog([
      "search",
      "dev",
      "-c",
      "am-core",
      "--since",
      "1d",
      "--from",
      "2026-12-21T10:00:00Z",
      "--to",
      "2026-12-21T11:00:00Z",
    ]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/give --since, or --from with --to, not both/);
  });

  it("points pctl's --days at --since, with the value converted", async () => {
    const r = await h.plog(["search", "dev", "-c", "am-core", "--days", "7"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/unknown option '--days': that's pctl's name; plog calls it --since/);
    expect(r.err).toContain("try:  plog search dev -c am-core --since 7d");
  });

  it.each([
    [
      "a time without a zone",
      "2026-12-21T10:00:00",
      /has no zone[\s\S]*--from 2026-12-21T10:00:00Z --to/,
    ],
    ["a date alone", "2026-12-21", /is a date without a time[\s\S]*--from 2026-12-21T00:00:00Z/],
    ["a time that doesn't exist", "2026-02-30T10:00:00Z", /isn't a real time/],
  ])("refuses %s", async (_, from, message) => {
    const r = await h.plog([
      "search",
      "dev",
      "-c",
      "am-core",
      "--from",
      from,
      "--to",
      "2026-12-21T11:00:00Z",
    ]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(message);
  });

  it("refuses --to in the future, and --from after --to", async () => {
    const future = await h.plog([
      "search",
      "dev",
      "-c",
      "am-core",
      "--from",
      "2026-12-21T17:00:00Z",
      "--to",
      "2026-12-21T19:00:00Z",
    ]);
    expect(future.err).toMatch(/--to 2026-12-21T19:00:00Z is in the future/);
    const backwards = await h.plog([
      "search",
      "dev",
      "-c",
      "am-core",
      "--from",
      "2026-12-21T12:00:00Z",
      "--to",
      "2026-12-21T11:00:00Z",
    ]);
    expect(backwards.err).toMatch(/isn't before --to/);
  });

  it("converts an offset to UTC and shows the window in UTC", async () => {
    await addDev();
    const r = await h.plog([
      "search",
      "dev",
      "-c",
      "am-core",
      "--from",
      "2026-12-21T06:00:00-05:00",
      "--to",
      "2026-12-21T07:00:00-05:00",
    ]);
    expect(r.code, r.err).toBe(0);
    expect(r.json.window).toEqual({ from: "2026-12-21T11:00:00Z", to: "2026-12-21T12:00:00Z" });
    expect(logRequests(r.tenant)[0]?.get("beginTime")).toBe("2026-12-21T11:00:00.000Z");
  });

  it("splits windows over 24 hours into 24-hour requests, oldest first", async () => {
    await addDev();
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "60h"]);
    expect(r.code, r.err).toBe(0);
    const spans = logRequests(r.tenant).map((p) => [p.get("beginTime"), p.get("endTime")]);
    expect(spans).toEqual([
      ["2026-12-19T06:00:00.000Z", "2026-12-20T06:00:00.000Z"],
      ["2026-12-20T06:00:00.000Z", "2026-12-21T06:00:00.000Z"],
      ["2026-12-21T06:00:00.000Z", "2026-12-21T18:00:00.000Z"],
    ]);
  });

  it("skips the part older than 30 days without a request and says so", async () => {
    await addDev();
    const r = await h.plog([
      "search",
      "dev",
      "-c",
      "am-core",
      "--from",
      "2026-11-20T00:00:00Z",
      "--to",
      "2026-11-22T00:00:00Z",
    ]);
    expect(r.code, r.err).toBe(0);
    expect(r.json.window).toEqual({ from: "2026-11-21T18:00:00Z", to: "2026-11-22T00:00:00Z" });
    expect(r.json.warnings[0]).toMatchObject({
      code: "retention",
      skipped: { from: "2026-11-20T00:00:00Z", to: "2026-11-21T18:00:00Z" },
    });
    expect(logRequests(r.tenant)[0]?.get("beginTime")).toBe("2026-11-21T18:00:00.000Z");
  });

  it("warns that a window ending now may be incomplete (expected on --since)", async () => {
    await addDev();
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "30m"]);
    expect(r.json.warnings).toEqual([
      expect.objectContaining({
        code: "recent_window",
        span: { from: "2026-12-21T17:57:00Z", to: "2026-12-21T18:00:00Z" },
      }),
    ]);
  });
});

describe("search: results (ADR 0009; pctl traps 2 and 5)", () => {
  const stored = [
    ...series(3, (t) => amCore(t, "WARN")),
    ...series(2, (t) => idmCore(t, "SEVERE"), 12),
  ];

  it("writes every event exactly as the tenant sent it, and a summary on stdout", async () => {
    await addDev();
    const tenant = fakeTenant({ events: stored });
    const r = await h.plog(["search", "dev", "-c", "am-core,idm-core", "--since", "1h"], {
      tenant,
    });
    expect(r.code, r.err).toBe(0);
    expect(r.json).toMatchObject({
      command: "search",
      conn: "dev",
      sources: ["am-core", "idm-core"],
      filters: { query: null, txid: null, level: "all", split_noise: false },
      events: 7,
      noise: null,
      pages: 1,
      requests: 1,
      truncated: false,
    });
    expect(r.json.reason).toBeUndefined();
    const file = r.json.file as string;
    expect(slashes(file)).toMatch(/^plog-out\/dev-search-20261221T180000Z\/events\.jsonl$/);
    // Oldest first, across both sources, in one request.
    expect(lines(file).map((l) => JSON.parse(l).source)).toEqual([
      "idm-core",
      "idm-core",
      "idm-core",
      "idm-core",
      "am-core",
      "am-core",
      "am-core",
    ]);
    expect(logRequests(tenant)[0]?.get("source")).toBe("am-core,idm-core");
    expect(r.json.covered).toEqual({ first: stored[3]?.timestamp, last: stored[2]?.timestamp });
  });

  it("keeps the tenant's bytes: escapes, number spelling, field order", async () => {
    await addDev();
    const ev =
      '{"payload":{"message":"a \\u003c b","n":1.50,"big":12345678901234567890},"source":"am-core","timestamp":"2026-12-21T17:40:00Z","type":"application/json"}';
    const body = `{\n  "result": [\n    ${ev}\n  ],\n  "resultCount": 1, "pagedResultsCookie": null}`;
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h"], {
      tenant: fakeTenant({ logsBody: body }),
    });
    expect(r.code, r.err).toBe(0);
    expect(readFileSync(join(h.home, r.json.file), "utf8")).toBe(`${ev}\n`);
  });

  it("follows the paging cookie and writes page by page", async () => {
    await addDev();
    const tenant = fakeTenant({ events: series(5, (t) => amCore(t, "INFO")), pageSize: 2 });
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h"], { tenant });
    expect(r.json).toMatchObject({ events: 5, pages: 4, requests: 4, truncated: false });
    const params = logRequests(tenant);
    expect(params[0]?.get("_pagedResultsCookie")).toBeNull();
    expect(params[1]?.get("_pagedResultsCookie")).toBeTruthy();
    expect(params[0]?.get("_pageSize")).toBe("1000");
  });

  it("writes the event a tenant repeats between two pages once, and counts it (ADR 0033)", async () => {
    await addDev();
    const events = series(7, (t) => amCore(t, "INFO"));
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h"], {
      tenant: fakeTenant({ events, pageSize: 3 }),
    });
    expect(r.json).toMatchObject({ events: 7, pages: 3, repeats_skipped: 2 });
    expect(lines(r.json.file)).toEqual(events.map((e) => JSON.stringify(e)));
  });

  it("keeps equal events that aren't a page's repeat: in the original data they are two", async () => {
    await addDev();
    const [a, b, c] = series(3, (t) => amCore(t, "INFO")) as [FakeEvent, FakeEvent, FakeEvent];
    const inside = [a, a, b, c];
    const one = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h"], {
      tenant: fakeTenant({ events: inside }),
    });
    expect(one.json).toMatchObject({ events: 4, repeats_skipped: 0 });
    // Two equal events, the second of them the page's last: the next page repeats only that one.
    const edge = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h"], {
      tenant: fakeTenant({ events: inside, pageSize: 2 }),
    });
    expect(edge.json).toMatchObject({ events: 4, repeats_skipped: 2 });
    // The repeat, and right after it an equal event of its own: only the repeat goes.
    const after = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h"], {
      tenant: fakeTenant({ events: [a, b, b, c], pageSize: 2 }),
    });
    expect(after.json).toMatchObject({ events: 4, repeats_skipped: 2 });
  });

  it("has no silent page cap: --max-events stops it and says truncated, with what it covered", async () => {
    await addDev();
    const events = series(5, (t) => amCore(t, "INFO"));
    const tenant = fakeTenant({ events, pageSize: 2 });
    const r = await h.plog(
      ["search", "dev", "-c", "am-core", "--since", "1h", "--max-events", "3"],
      { tenant },
    );
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({
      events: 3,
      truncated: true,
      reason: "stopped at --max-events 3",
    });
    expect(r.json.covered).toEqual({ first: events[0]?.timestamp, last: events[2]?.timestamp });
    expect(lines(r.json.file)).toHaveLength(3);
  });

  it("exits 5 on a truncated result with --strict, and says where to carry on", async () => {
    await addDev();
    const events = series(5, (t) => amCore(t, "INFO"));
    const r = await h.plog(
      ["search", "dev", "-c", "am-core", "--since", "1h", "--max-events", "2", "--strict"],
      {
        tenant: fakeTenant({ events }),
      },
    );
    expect(r.code).toBe(5);
    expect(r.json.truncated).toBe(true);
    expect(r.err).toMatch(/the result was truncated \(stopped at --max-events 2\)/);
    expect(r.err).toContain(
      `try:  plog search dev -c am-core --from ${events[1]?.timestamp} --to 2026-12-21T18:00:00Z`,
    );
  });

  it("is not truncated when --max-events is exactly what there was", async () => {
    await addDev();
    const r = await h.plog(
      ["search", "dev", "-c", "am-core", "--since", "1h", "--max-events", "3"],
      {
        tenant: fakeTenant({ events: series(3, (t) => amCore(t, "INFO")) }),
      },
    );
    expect(r.json).toMatchObject({ events: 3, truncated: false });
  });

  it("keeps what it wrote when the tenant fails mid-run, says so, and exits 4", async () => {
    await addDev();
    const tenant = fakeTenant({
      events: series(4, (t) => amCore(t, "INFO")),
      pageSize: 2,
      failures: [],
    });
    // First page fine, then the tenant keeps failing.
    let calls = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (new URL(String(input)).pathname === "/monitoring/logs" && ++calls > 1) {
        return new Response("{}", { status: 503 });
      }
      return tenant.fetch(input, init);
    };
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h"], {
      tenant: { ...tenant, fetch },
    });
    expect(r.code).toBe(4);
    expect(r.json).toMatchObject({ events: 2, truncated: true });
    expect(r.json.reason).toMatch(
      /^the tenant kept failing: couldn't get log events from tenant\.example\.com: HTTP 503/,
    );
    expect(lines(r.json.file)).toHaveLength(2);
    expect(r.err).toMatch(/error: couldn't get log events/);
  });

  it("exits 3 when the tenant refuses the key", async () => {
    await addDev();
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h"], {
      env: { PLOG_DEV_LOG_API_SECRET: "wrong" },
    });
    expect(r.code).toBe(3);
    expect(r.err).toMatch(/refused the log API key of profile dev \(HTTP 401\)/);
    expect(r.out).toBe("");
  });

  it("refuses -o that looks like a file (pctl's -o was one)", async () => {
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h", "-o", "logs.jsonl"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("try:  plog search dev -c am-core --since 1h -o logs");
  });
});

describe("search: sources (pctl defaulted -c to idm-config)", () => {
  it("needs -c", async () => {
    const r = await h.plog(["search", "dev", "--since", "1h"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/plog search needs -c: which log sources to read/);
  });

  it("checks names against the cached list, and asks the tenant only for a name it lacks", async () => {
    await addDev();
    const known = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h"]);
    expect(known.tenant.requests.map((q) => new URL(q.url).pathname)).toEqual(["/monitoring/logs"]);
    const r = await h.plog(["search", "dev", "-c", "am-cor,idm-core", "--since", "1h"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/unknown source am-cor \(did you mean am-core\?\)/);
    expect(r.err).toContain("try:  plog search dev -c am-core,idm-core --since 1h");
    expect(r.tenant.requests.map((q) => new URL(q.url).pathname)).toEqual([
      "/monitoring/logs/sources",
    ]);
  });

  it("points pctl's --component at --source", async () => {
    const r = await h.plog(["search", "dev", "--component", "am-core", "--since", "1h"]);
    expect(r.err).toContain("try:  plog search dev --source am-core --since 1h");
  });
});

describe("search: filters on the tenant (ADR 0008; pctl traps 3 and 4)", () => {
  const stored = [
    ...series(2, (t) => amCore(t, "ERROR")),
    ...series(3, (t) => amCore(t, "DEBUG"), 11),
    ...series(2, (t) => envAccess(t, "error"), 12),
    ...series(2, (t) => idmCore(t, "SEVERE"), 13),
    ...series(2, (t) => idmCore(t, "INFO"), 14),
  ];

  it("--level error is one filter for JSON level, severity and text lines, sent to the tenant", async () => {
    await addDev();
    const tenant = fakeTenant({ events: stored });
    const r = await h.plog(
      [
        "search",
        "dev",
        "-c",
        "am-core,environment-access,idm-core",
        "--since",
        "1h",
        "--level",
        "error",
      ],
      { tenant },
    );
    expect(r.code, r.err).toBe(0);
    const sent = logRequests(tenant)[0]?.get("_queryFilter") ?? "";
    expect(sent).toContain('/payload/level eq "ERROR"');
    expect(sent).toContain('/payload/severity eq "SEVERE"');
    expect(sent).toContain('/payload sw "SEVERE:"');
    expect(sent).not.toMatch(/WARN/);
    expect(r.json.filters.query).toBe(sent);
    // 2 am-core ERROR, 2 environment-access error, 2 idm-core SEVERE lines; no headers, no INFO.
    expect(r.json.events).toBe(6);
  });

  it("names levels: pctl's -l 1 (meant as errors) points at --level error", async () => {
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h", "-l", "1"]);
    expect(r.err).toContain("try:  plog search dev -c am-core --since 1h --level error");
    expect(r.err).toMatch(/kept warnings too/);
  });

  it("combines -q with --level, and sends --txid without re-checking it after download", async () => {
    await addDev();
    const tenant = fakeTenant({
      events: [
        ...series(2, (t) => amAccess(t, "tx-9")),
        ...series(2, (t) => amAccess(t, "tx-1"), 11),
      ],
    });
    const r = await h.plog(
      [
        "search",
        "dev",
        "-c",
        "am-access",
        "--since",
        "1h",
        "--txid",
        "tx-9",
        "-q",
        '/payload/eventName eq "AM-ACCESS-OUTCOME"',
        "--level",
        "info",
      ],
      { tenant },
    );
    expect(r.code, r.err).toBe(0);
    const p = logRequests(tenant)[0];
    expect(p?.get("transactionId")).toBe("tx-9");
    expect(p?.get("_queryFilter")).toMatch(
      /^\(\/payload\/eventName eq "AM-ACCESS-OUTCOME"\) and \(/,
    );
    expect(r.json.events).toBe(2);
  });

  it("refuses a path without its leading / before sending (the tenant answers 500)", async () => {
    const r = await h.plog([
      "search",
      "dev",
      "-c",
      "am-core",
      "--since",
      "1h",
      "-q",
      'payload/level eq "ERROR" and /payload co "x"',
    ]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/the filter path payload\/level needs a leading \//);
    expect(r.err).toContain(
      `try:  plog search dev -c am-core --since 1h -q '/payload/level eq "ERROR" and /payload co "x"'`,
    );
    expect(r.tenant.requests).toHaveLength(0);
  });

  it("explains a 500 on the first page of a search with -q", async () => {
    await addDev();
    const r = await h.plog([
      "search",
      "dev",
      "-c",
      "am-core",
      "--since",
      "1h",
      "-q",
      '/payload/level zz "x"',
    ]);
    expect(r.code).toBe(4);
    expect(r.err).toMatch(/couldn't parse the -q filter/);
  });

  it("warns that a field filter misses split entries, with the form that catches both halves", async () => {
    await addDev();
    const r = await h.plog([
      "search",
      "dev",
      "-c",
      "idm-config",
      "--since",
      "1h",
      "-q",
      '/payload/objectId eq "repo.ds"',
    ]);
    expect(r.json.warnings).toContainEqual(
      expect.objectContaining({
        code: "field_filter_split",
        catch_both: '(/payload/objectId eq "repo.ds") or /payload co "repo.ds"',
      }),
    );
  });

  it("doesn't give that warning for text-only sources", async () => {
    await addDev();
    const r = await h.plog([
      "search",
      "dev",
      "-c",
      "idm-core",
      "--from",
      "2026-12-21T10:00:00Z",
      "--to",
      "2026-12-21T11:00:00Z",
      "--level",
      "warn",
    ]);
    expect(r.json.warnings).toEqual([]);
  });

  it("counts fragments of split entries and keeps them as returned", async () => {
    await addDev();
    const tenant = fakeTenant({
      events: [...series(2, (t) => amAccess(t)), ...series(2, (t) => fragment(t), 11)],
    });
    const r = await h.plog(["search", "dev", "-c", "am-access", "--since", "1h"], { tenant });
    expect(r.json.events).toBe(4);
    expect(r.json.warnings).toContainEqual(
      expect.objectContaining({ code: "split_entries", count: 2 }),
    );
  });
});

describe("search: noise (off by default; --split-noise moves it)", () => {
  const noisy = BUILT_IN_NOISE[0] as string;
  const stored = [
    ...series(3, (t) => amCore(t, "DEBUG", noisy)),
    ...series(2, (t) => amCore(t, "DEBUG"), 11),
  ];

  it("keeps every event by default", async () => {
    await addDev();
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h"], {
      tenant: fakeTenant({ events: stored }),
    });
    expect(r.json).toMatchObject({ events: 5, noise: null });
    expect(existsSync(join(h.home, "plog-out/dev-search-20261221T180000Z/noise.jsonl"))).toBe(
      false,
    );
  });

  it("--split-noise moves the noise list's loggers to noise.jsonl; nothing is lost", async () => {
    await addDev();
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h", "--split-noise"], {
      tenant: fakeTenant({ events: stored }),
    });
    expect(r.json).toMatchObject({
      events: 2,
      filters: { split_noise: true },
      noise: { events: 3 },
    });
    expect(slashes(r.json.noise.file)).toBe("plog-out/dev-search-20261221T180000Z/noise.jsonl");
    expect(lines(r.json.noise.file)).toHaveLength(3);
    expect(lines(r.json.file)).toHaveLength(2);
  });

  it("reads noise.json to add and remove loggers", async () => {
    await addDev();
    writeFileSync(
      join(h.home, "noise.json"),
      JSON.stringify({ version: 1, add: ["org.example.am.Widget"], remove: [noisy] }),
    );
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h", "--split-noise"], {
      tenant: fakeTenant({ events: stored }),
    });
    expect(r.json).toMatchObject({ events: 3, noise: { events: 2 } });
  });

  it("refuses a damaged noise.json without guessing (exit 1)", async () => {
    await addDev();
    writeFileSync(join(h.home, "noise.json"), "{not json");
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h", "--split-noise"]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/noise\.json isn't valid JSON/);
  });

  it("points pctl's --no-default-noise-filter at the new default", async () => {
    const r = await h.plog([
      "search",
      "dev",
      "-c",
      "am-core",
      "--since",
      "1h",
      "--no-default-noise-filter",
    ]);
    expect(r.err).toMatch(/plog keeps every event by default/);
    expect(r.err).toContain("try:  plog search dev -c am-core --since 1h\n");
  });
});

describe("search: /payload co on JSON sources", () => {
  const text = '/payload co "widget"';
  it("matches nothing in JSON events, as on the tenant, and warns that it can't", async () => {
    await addDev();
    const tenant = fakeTenant({ events: series(3, (t) => amCore(t, "INFO")) });
    const args = ["search", "dev", "-c", "am-core", "--since", "1h", "-q"];
    const r = await h.plog([...args, text], { tenant });
    expect(r.json.events).toBe(0);
    const w = r.json.warnings.find((x: { code: string }) => x.code === "text_filter_json");
    expect(w.message).toMatch(/am-core holds JSON events/);
    const field = await h.plog([...args, '/payload/message co "widget"'], { tenant });
    expect(field.json.events).toBe(3);
    const codes = field.json.warnings.map((x: { code: string }) => x.code);
    expect(codes).not.toContain("text_filter_json");
  });
  it("doesn't warn when a text source is searched, or the filter also names a field", async () => {
    await addDev();
    for (const [c, q] of [
      ["am-core,idm-core", text],
      ["idm-everything", text],
      ["am-core", `/payload/message co "widget" or ${text}`],
    ]) {
      const r = await h.plog([
        "search",
        "dev",
        "-c",
        c as string,
        "--since",
        "1h",
        "-q",
        q as string,
      ]);
      const codes = r.json.warnings.map((x: { code: string }) => x.code);
      expect(codes).not.toContain("text_filter_json");
    }
  });
});

describe("search: the shared rate limit", () => {
  it("pauses a little when 10 or fewer requests are left, longer the fewer, and counts it", async () => {
    await addDev();
    const tenant = fakeTenant({
      events: series(4, (t) => amCore(t, "INFO")),
      pageSize: 2,
      remaining: 10,
      repeatsAtEdges: false,
    });
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h", "-v"], { tenant });
    expect(r.json).toMatchObject({ events: 4, rate_limit_waits: 2 });
    expect(r.io.waits).toEqual([4000, 6000]); // 9 left, then 8 (ADR 0022)
    expect(r.err).toMatch(/9 requests left this minute: pausing 4 s so other readers keep/);
  });

  it("waits for the reset the tenant announces after a 429", async () => {
    await addDev();
    const tenant = fakeTenant({ failures: [{ path: "/monitoring/logs", status: 429 }] });
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const res = await tenant.fetch(input, init);
      if (res.status !== 429) return res;
      return new Response("{}", {
        status: 429,
        headers: { "x-ratelimit-reset": String(Date.parse("2026-12-21T18:00:20Z") / 1000) },
      });
    };
    const r = await h.plog(["search", "dev", "-c", "am-core", "--since", "1h"], {
      tenant: { ...tenant, fetch },
    });
    expect(r.code, r.err).toBe(0);
    expect(r.io.waits).toEqual([21000]);
    expect(r.json).toMatchObject({ requests: 2, rate_limit_waits: 1 });
  });
});
