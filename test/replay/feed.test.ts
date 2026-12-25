import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Io } from "../../src/core/io";
import { amCore, type FakeEvent, series } from "../fixtures/logs";
import { fakeTenant, LOG_KEY_ID, LOG_SECRET, PLATFORM } from "../fixtures/tenant";
import { slashes, TEST_NOW } from "../helpers";
import { useHarness } from "./harness";

const h = useHarness();
const T0 = Date.parse(TEST_NOW);

async function addDev(): Promise<void> {
  const r = await h.plog([
    "conn",
    "add",
    "dev",
    "--platform",
    PLATFORM,
    "--log-api-key",
    LOG_KEY_ID,
    "--log-api-secret",
    LOG_SECRET,
  ]);
  expect(r.code, r.err).toBe(0);
}

/**
 * A clock that moves when the command sleeps, shared with the fake tenant; with `tick`, also a
 * little each time the command looks at it, as a real one does.
 */
function clock(startMs = T0, tick = 0): Partial<Io> & { ms: () => number } {
  let t = startMs;
  return {
    ms: () => t,
    now: () => {
      t += tick;
      return new Date(t);
    },
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}

/** One event every 5 s from `fromMin` minutes before T0 to `toMin` minutes after it. */
function stream(fromMin: number, toMin: number): FakeEvent[] {
  const n = ((fromMin + toMin) * 60) / 5;
  return series(n, (t) => amCore(t, "INFO"), -toMin, 5);
}

/** Every line the feed wrote into a folder, in file order. */
function written(dir: string): string[] {
  const d = join(h.home, dir);
  return readdirSync(d)
    .filter((f) => f.endsWith(".jsonl"))
    .sort()
    .flatMap((f) => readFileSync(join(d, f), "utf8").trimEnd().split("\n").filter(Boolean));
}

const timesOf = (lines: string[]) => lines.map((l) => JSON.parse(l).timestamp as string);

describe("feed (ADR 0021)", () => {
  it("writes each event once, a lag behind live, and saves its place", async () => {
    await addDev();
    const events = stream(10, 10);
    const c = clock();
    const tenant = fakeTenant({ events, clock: c.ms });
    const r = await h.plog(["feed", "dev", "-c", "am-core", "-o", "f", "--duration", "5m"], {
      tenant,
      io: c,
    });
    expect(r.code, r.err).toBe(0);
    // Started at T0 − 2m (no state, no --from), read up to now − 2m each minute for 5 minutes.
    const got = timesOf(written("f"));
    const expected = events
      .map((e) => e.timestamp)
      .filter((t) => Date.parse(t) >= T0 - 120_000 && Date.parse(t) < T0 + 3 * 60_000);
    expect(got).toEqual(expected);
    expect(new Set(got).size).toBe(got.length);
    expect(r.json).toMatchObject({
      command: "feed",
      from: "2026-12-21T17:58:00Z",
      to: "2026-12-21T18:03:00Z",
      events: expected.length,
      stopped_by: "duration",
    });
    expect(slashes(r.json.state)).toBe("f/feed-state.json");
    expect(r.json.repeats_skipped).toBeGreaterThan(0); // the overlap was read again, not written again
    const state = JSON.parse(readFileSync(join(h.home, "f/feed-state.json"), "utf8"));
    expect(state).toMatchObject({
      version: 1,
      conn: "dev",
      sources: ["am-core"],
      filter: null,
      cursor: "2026-12-21T18:03:00.000Z",
    });
  });

  it("catches events the tenant stores late, which a short lag would miss", async () => {
    await addDev();
    const events = stream(10, 10);
    // Every third event becomes searchable 50 s late (the live check saw up to ~45 s).
    const storedAfter = (e: FakeEvent) => ((Date.parse(e.timestamp) / 5000) % 3 === 0 ? 50_000 : 0);
    const expectedIn = (from: number, to: number) =>
      events.map((e) => e.timestamp).filter((t) => Date.parse(t) >= from && Date.parse(t) < to);

    const c1 = clock();
    const ok = await h.plog(["feed", "dev", "-c", "am-core", "-o", "lagged", "--duration", "5m"], {
      tenant: fakeTenant({ events, clock: c1.ms, storedAfter }),
      io: c1,
    });
    expect(timesOf(written("lagged"))).toEqual(expectedIn(T0 - 120_000, T0 + 3 * 60_000));

    const c2 = clock();
    const short = await h.plog(
      [
        "feed",
        "dev",
        "-c",
        "am-core",
        "-o",
        "short",
        "--duration",
        "5m",
        "--lag",
        "5s",
        "--overlap",
        "0",
      ],
      {
        tenant: fakeTenant({ events, clock: c2.ms, storedAfter }),
        io: c2,
      },
    );
    expect(short.code, short.err).toBe(0);
    const want = expectedIn(T0 - 5_000, T0 + 5 * 60_000 - 5_000);
    const missed = want.filter((t) => !timesOf(written("short")).includes(t));
    expect(missed.length).toBeGreaterThan(5);
    expect(ok.json.events).toBeGreaterThan(0);
  });

  it("continues from the state file: two runs write every event once, with no gap", async () => {
    await addDev();
    const events = stream(10, 20);
    const c1 = clock();
    await h.plog(["feed", "dev", "-c", "am-core", "-o", "f", "--duration", "3m"], {
      tenant: fakeTenant({ events, clock: c1.ms }),
      io: c1,
    });
    const c2 = clock(T0 + 10 * 60_000); // started again 10 minutes later
    const r2 = await h.plog(["feed", "dev", "-c", "am-core", "-o", "f", "--duration", "2m"], {
      tenant: fakeTenant({ events, clock: c2.ms }),
      io: c2,
    });
    expect(r2.json.from).toBe("2026-12-21T18:01:00Z");
    const got = timesOf(written("f"));
    expect(new Set(got).size).toBe(got.length);
    expect(got).toEqual(
      events
        .map((e) => e.timestamp)
        .filter((t) => Date.parse(t) >= T0 - 120_000 && Date.parse(t) < T0 + 10 * 60_000),
    );
  });

  it("backfills from --from in steps of at most a day, saving its place as it goes", async () => {
    await addDev();
    const old = series(3, (t) => amCore(t, "INFO"), 36 * 60, 3600); // 36 h ago, hourly
    const c = clock();
    const tenant = fakeTenant({ events: old, clock: c.ms });
    const r = await h.plog(
      [
        "feed",
        "dev",
        "-c",
        "am-core",
        "-o",
        "b",
        "--from",
        "2026-12-19T12:00:00Z",
        "--duration",
        "1s",
      ],
      { tenant, io: c },
    );
    expect(r.code, r.err).toBe(0);
    expect(r.json.events).toBe(3);
    const windows = tenant.requests
      .filter((q) => new URL(q.url).pathname === "/monitoring/logs")
      .map((q) => [
        new URL(q.url).searchParams.get("beginTime"),
        new URL(q.url).searchParams.get("endTime"),
      ]);
    // 24 hours exactly, the overlap included: the tenant refuses anything longer (live: a 400).
    expect(windows[0]).toEqual(["2026-12-19T12:00:00.000Z", "2026-12-20T12:00:00.000Z"]);
    expect(windows[1]).toEqual(["2026-12-20T11:59:30.000Z", "2026-12-21T11:59:30.000Z"]);
    expect(windows.length).toBeGreaterThanOrEqual(3);
  });

  it("writes nothing from before its start: the overlap never reaches past --from", async () => {
    await addDev();
    const events = stream(10, 10);
    const c = clock();
    const tenant = fakeTenant({ events, clock: c.ms });
    // now − lag is 17:58:00; start 10 s before it, so a 30 s overlap would reach past the start.
    const from = "2026-12-21T17:57:50.000Z";
    const args = ["feed", "dev", "-c", "am-core", "-o", "s"];
    const first = await h.plog([...args, "--from", from, "--duration", "1s"], { tenant, io: c });
    expect(first.code, first.err).toBe(0);
    expect(timesOf(written("s"))[0]).toBe(from);
    // A restart right after it reads its overlap again, still not past the start.
    const again = await h.plog([...args, "--duration", "2m"], { tenant, io: c });
    expect(again.code, again.err).toBe(0);
    const all = timesOf(written("s"));
    expect(all.filter((t) => t < from)).toEqual([]);
    expect(new Set(all).size).toBe(all.length);
  });

  it("refuses a state file for other sources or filters, and --from with a state", async () => {
    await addDev();
    const c = clock();
    await h.plog(["feed", "dev", "-c", "am-core", "-o", "f", "--duration", "1s"], { io: c });
    const other = await h.plog(["feed", "dev", "-c", "am-access", "-o", "f", "--duration", "1s"]);
    expect(other.code).toBe(2);
    expect(slashes(other.err)).toMatch(
      /f\/feed-state\.json belongs to another feed \(dev -c am-core\)/,
    );
    const from = await h.plog([
      "feed",
      "dev",
      "-c",
      "am-core",
      "-o",
      "f",
      "--from",
      "2026-12-21T10:00:00Z",
    ]);
    expect(from.code).toBe(2);
    expect(from.err).toMatch(/--from conflicts with the saved state/);
  });

  it("--stdout writes only the events on stdout and the summary on stderr; it needs --state", async () => {
    await addDev();
    const missing = await h.plog(["feed", "dev", "-c", "am-core", "--stdout"]);
    expect(missing.code).toBe(2);
    expect(missing.err).toMatch(/--stdout needs --state/);
    const events = stream(5, 5);
    const c = clock();
    const r = await h.plog(
      ["feed", "dev", "-c", "am-core", "--stdout", "--state", "s.json", "--duration", "2m"],
      { tenant: fakeTenant({ events, clock: c.ms }), io: c },
    );
    expect(r.code, r.err).toBe(0);
    const lines = r.out.trimEnd().split("\n");
    expect(lines.every((l) => JSON.parse(l).source === "am-core")).toBe(true);
    expect(JSON.parse(r.err.slice(r.err.indexOf("{\n"))).files).toBe("stdout");
    expect(existsSync(join(h.home, "s.json"))).toBe(true);
  });

  it("rotates to a new file past --rotate", async () => {
    await addDev();
    const events = stream(10, 10);
    const c = clock();
    const r = await h.plog(
      ["feed", "dev", "-c", "am-core", "-o", "rot", "--rotate", "2KB", "--duration", "5m"],
      { tenant: fakeTenant({ events, clock: c.ms }), io: c },
    );
    expect(r.json.files.length).toBeGreaterThan(2);
    expect(timesOf(written("rot")).length).toBe(r.json.events);
  });

  it("stays under --max-rate and reports how far behind that leaves it", async () => {
    await addDev();
    const events = stream(10, 10);
    const c = clock();
    const r = await h.plog(
      [
        "feed",
        "dev",
        "-c",
        "am-core",
        "-o",
        "slow",
        "--from",
        "2026-12-21T17:50:00Z",
        "--max-rate",
        "2",
        "--duration",
        "3m",
      ],
      {
        tenant: fakeTenant({ events, clock: c.ms, pageSize: 5 }),
        io: c,
      },
    );
    expect(r.code, r.err).toBe(0);
    expect(r.json.cap_waits).toBeGreaterThan(0);
    expect(r.json.behind_max_seconds).toBeGreaterThan(0);
    expect(r.err).toMatch(/s behind now − lag \|/);
  });

  describe("a progress line a minute", () => {
    /** When each line came, in seconds after the start, and how far behind it says the feed is. */
    const watched = (c: ReturnType<typeof clock>) => {
      const lines: Array<{ at: number; behind: number }> = [];
      const err = (text: string) => {
        const m = /, (\d+)s behind now − lag \|/.exec(text);
        if (m) lines.push({ at: (c.ms() - T0) / 1000, behind: Number(m[1]) });
      };
      return { lines, err };
    };
    /** The longest time without a line, the start included. */
    const longestGap = (lines: Array<{ at: number }>) =>
      Math.max(...lines.map((l, i) => l.at - (lines[i - 1]?.at ?? 0)));
    const backfill = ["feed", "dev", "-c", "am-core", "--from", "2026-12-21T17:00:00Z"];

    it("in a long read that --max-rate holds back", async () => {
      await addDev();
      const c = clock();
      const { lines, err } = watched(c);
      const r = await h.plog([...backfill, "-o", "p1", "--max-rate", "2", "--duration", "20m"], {
        tenant: fakeTenant({ events: stream(60, 30), clock: c.ms, pageSize: 10 }),
        io: { ...c, err },
      });
      expect(r.code, r.err).toBe(0);
      expect(lines.length).toBeGreaterThanOrEqual(18);
      expect(longestGap(lines)).toBeLessThanOrEqual(75);
      expect(r.json.behind_max_seconds).toBe(Math.max(...lines.map((l) => l.behind), 58 * 60));
    });

    it.each([
      ["of many pages, without any waits", "60", 5000],
      ["with waits that end between two lines", "2", 20_000],
    ])("in a long read %s", async (_, maxRate, answerMs) => {
      await addDev();
      const c = clock();
      const { lines, err } = watched(c);
      const tenant = fakeTenant({ events: stream(60, 30), clock: c.ms, pageSize: 10 });
      const fetch: typeof globalThis.fetch = async (input, init) => {
        if (new URL(String(input)).pathname === "/monitoring/logs") await c.sleep?.(answerMs);
        return tenant.fetch(input, init);
      };
      const argv = [...backfill, "-o", `p${maxRate}`, "--max-rate", maxRate, "--duration", "6m"];
      const r = await h.plog(argv, { tenant: { ...tenant, fetch }, io: { ...c, err } });
      expect(r.code, r.err).toBe(0);
      expect(lines.length).toBeGreaterThanOrEqual(5);
      expect(longestGap(lines)).toBeLessThanOrEqual(65);
    });

    it("while the tenant answers slowly or makes it wait for the rate limit", async () => {
      await addDev();
      const c = clock();
      const { lines, err } = watched(c);
      const tenant = fakeTenant({ events: stream(60, 30), clock: c.ms, pageSize: 100 });
      let calls = 0;
      const fetch: typeof globalThis.fetch = async (input, init) => {
        if (new URL(String(input)).pathname !== "/monitoring/logs")
          return tenant.fetch(input, init);
        if (++calls % 4 === 0) {
          await c.sleep?.(8000);
          return tenant.fetch(input, init);
        }
        return new Response("{}", { status: 429, headers: { "retry-after": "50" } });
      };
      const r = await h.plog([...backfill, "-o", "p2", "--duration", "20m"], {
        tenant: { ...tenant, fetch },
        io: { ...c, err },
      });
      expect(r.code, r.err).toBe(0);
      expect(lines.length).toBeGreaterThanOrEqual(15);
      expect(longestGap(lines)).toBeLessThanOrEqual(75);
      // Each page took 158 s, so it fell further behind while it read than it was at the start.
      expect(Math.max(...lines.map((l) => l.behind))).toBeLessThanOrEqual(
        r.json.behind_max_seconds,
      );
    });

    it("comes after the read when the feed keeps up, so it says where the read got to", async () => {
      await addDev();
      const c = clock(T0, 1);
      const { lines, err } = watched(c);
      const tenant = fakeTenant({ events: stream(10, 30), clock: c.ms, pageSize: 4 });
      const fetch: typeof globalThis.fetch = async (input, init) => {
        await c.sleep?.(1000);
        return tenant.fetch(input, init);
      };
      const r = await h.plog(["feed", "dev", "-c", "am-core", "-o", "p3", "--duration", "15m"], {
        tenant: { ...tenant, fetch },
        io: { ...c, err },
      });
      expect(r.code, r.err).toBe(0);
      expect(r.json.pages).toBeGreaterThan(3 * lines.length);
      expect(Math.max(...lines.map((l) => l.behind))).toBeLessThanOrEqual(10);
      expect(longestGap(lines)).toBeLessThanOrEqual(75);
    });

    it("also between reads far apart", async () => {
      await addDev();
      const c = clock();
      const { lines, err } = watched(c);
      const argv = [
        "feed",
        "dev",
        "-c",
        "am-core",
        "-o",
        "p4",
        "--every",
        "5m",
        "--duration",
        "20m",
      ];
      const r = await h.plog(argv, {
        tenant: fakeTenant({ events: stream(10, 30), clock: c.ms }),
        io: { ...c, err },
      });
      expect(r.code, r.err).toBe(0);
      expect(longestGap(lines)).toBeLessThanOrEqual(75);
      expect(r.json.pages).toBeLessThanOrEqual(8);
    });
  });

  it("keeps going through errors, then gives up after 5 minutes with its place saved (exit 4)", async () => {
    await addDev();
    const events = stream(10, 10);
    const c = clock();
    const tenant = fakeTenant({ events, clock: c.ms });
    let calls = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (new URL(String(input)).pathname === "/monitoring/logs" && ++calls > 1)
        return new Response("{}", { status: 503 });
      return tenant.fetch(input, init);
    };
    const r = await h.plog(["feed", "dev", "-c", "am-core", "-o", "e"], {
      tenant: { ...tenant, fetch },
      io: c,
    });
    expect(r.code).toBe(4);
    expect(r.json).toMatchObject({ stopped_by: "errors" });
    expect(r.json.errors).toBeGreaterThan(1);
    expect(r.err).toMatch(/gave up after 5 minutes[\s\S]*run the same command again/);
    expect(existsSync(join(h.home, "e/feed-state.json"))).toBe(true);
  });

  it("sends --level and -q to the tenant", async () => {
    await addDev();
    const c = clock();
    const tenant = fakeTenant({ events: stream(5, 5), clock: c.ms });
    await h.plog(
      [
        "feed",
        "dev",
        "-c",
        "am-core",
        "-o",
        "lv",
        "--level",
        "error",
        "-q",
        '/payload/logger co "Widget"',
        "--duration",
        "1s",
      ],
      { tenant, io: c },
    );
    const q = tenant.requests.find((x) => new URL(x.url).pathname === "/monitoring/logs");
    expect(new URL(q?.url as string).searchParams.get("_queryFilter")).toMatch(
      /^\(\/payload\/logger co "Widget"\) and \(\/payload\/level eq "SEVERE"/,
    );
  });

  it("refuses a damaged state file without guessing (exit 1)", async () => {
    await addDev();
    writeFileSync(join(h.home, "bad.json"), "{not json");
    const r = await h.plog(["feed", "dev", "-c", "am-core", "--stdout", "--state", "bad.json"]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/bad\.json isn't a feed state plog can read/);
  });
});
