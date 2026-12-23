import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Io } from "../../src/core/io";
import { BUILT_IN_NOISE } from "../../src/core/noise";
import { amAccess, amCore, type FakeEvent, idmCore, series } from "../fixtures/logs";
import { fakeTenant, LOG_KEY_ID, LOG_SECRET, PLATFORM } from "../fixtures/tenant";
import { TEST_NOW } from "../helpers";
import { useHarness } from "./harness";

const h = useHarness();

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

/** A clock that moves forward when the command sleeps, so --duration and give-up times pass. */
function clock(onSleep?: (atMs: number) => void): Partial<Io> & { slept: number[] } {
  let t = Date.parse(TEST_NOW);
  const slept: number[] = [];
  return {
    slept,
    now: () => new Date(t),
    sleep: async (ms: number) => {
      slept.push(ms);
      t += ms;
      onSleep?.(t);
    },
  };
}

function lines(file: string): string[] {
  const text = readFileSync(join(h.home, file), "utf8");
  return text === "" ? [] : text.trimEnd().split("\n");
}

const batch1 = series(3, (t) => amCore(t, "INFO"), 1);
const batch2 = [batch1[2] as FakeEvent, ...series(2, (t) => idmCore(t, "WARNING"), 0, 2)];

describe("tail", () => {
  it("polls every 5 s with the cookie, writes events as sent, and stops at --duration", async () => {
    await addDev();
    const tenant = fakeTenant({ tail: [batch1, batch2] });
    const r = await h.plog(["tail", "dev", "-c", "am-core,idm-core", "--duration", "12s"], {
      tenant,
      io: clock(),
    });
    expect(r.code, r.err).toBe(0);
    const polls = tenant.requests.filter(
      (q) => new URL(q.url).pathname === "/monitoring/logs/tail",
    );
    expect(polls).toHaveLength(4); // at 0, 5, 10 and 12 s
    expect(new URL(polls[0]?.url as string).searchParams.get("source")).toBe("am-core,idm-core");
    expect(new URL(polls[1]?.url as string).searchParams.get("_pagedResultsCookie")).toBe("tail-1");
    expect(r.json).toMatchObject({
      command: "tail",
      events: { "am-core": 3, "idm-core": 4 },
      total: 7,
      duplicates: 1,
      noise: null,
      errors: 0,
      gaps: [],
      polls: 4,
      seconds: 12,
      stopped_by: "duration",
    });
    const written = lines(r.json.file);
    expect(written).toHaveLength(7);
    expect(written[0]).toBe(JSON.stringify(batch1[0]));
  });

  it("drops an event the endpoint sends twice, byte for byte, and counts it", async () => {
    await addDev();
    const again = [...batch1];
    const r = await h.plog(["tail", "dev", "-c", "am-core", "--duration", "6s"], {
      tenant: fakeTenant({ tail: [batch1, again] }),
      io: clock(),
    });
    expect(r.json).toMatchObject({ total: 3, duplicates: 3 });
  });

  it("stops on Ctrl-C after one last poll, and still prints the summary", async () => {
    await addDev();
    let press: (() => void) | undefined;
    const io = clock(() => press?.());
    const tenant = fakeTenant({ tail: [batch1, batch2] });
    const run = h.plog(["tail", "dev", "-c", "am-core,idm-core"], {
      tenant,
      io: {
        ...io,
        onInterrupt: (handler) => {
          press = handler;
          return () => {
            press = undefined;
          };
        },
      },
    });
    const r = await run;
    expect(r.code, r.err).toBe(0);
    expect(r.json).toMatchObject({ stopped_by: "interrupt", polls: 2, total: 7 });
  });

  it("keeps going through errors, reports the gap, and carries on", async () => {
    await addDev();
    const tenant = fakeTenant({ tail: [batch1, batch2] });
    let call = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (new URL(String(input)).pathname === "/monitoring/logs/tail") {
        call++;
        if (call >= 2 && call <= 17) return new Response("{}", { status: 503 }); // four failed polls of 4 tries
      }
      return tenant.fetch(input, init);
    };
    const r = await h.plog(["tail", "dev", "-c", "am-core,idm-core", "--duration", "120s"], {
      tenant: { ...tenant, fetch },
      io: clock(),
    });
    expect(r.code, r.err).toBe(0);
    // Good poll at 0 s; four failed polls (7 s of retries each, 15 s apart); good again at 93 s:
    // more than a minute without a good poll is reported. (Two failed polls, 49 s, wouldn't be.)
    expect(r.json.errors).toBe(4);
    expect(r.json.total).toBe(7);
    expect(r.json.gaps).toEqual([
      expect.objectContaining({
        from: "2026-12-21T18:00:00Z",
        to: "2026-12-21T18:01:33Z",
        why: expect.stringMatching(/polls failed/),
      }),
    ]);
    expect(r.err).toMatch(
      /warning: couldn't get the tail from tenant\.example\.com: HTTP 503\. plog keeps trying\./,
    );
  });

  it("gives up after 5 minutes of failed polls (exit 4), keeping the file", async () => {
    await addDev();
    const tenant = fakeTenant({ tail: [batch1] });
    let call = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (new URL(String(input)).pathname === "/monitoring/logs/tail" && ++call > 1) {
        return new Response("{}", { status: 503 });
      }
      return tenant.fetch(input, init);
    };
    const r = await h.plog(["tail", "dev", "-c", "am-core"], {
      tenant: { ...tenant, fetch },
      io: clock(),
    });
    expect(r.code).toBe(4);
    expect(r.json).toMatchObject({ stopped_by: "errors", total: 3 });
    expect(r.err).toMatch(/gave up after 5 minutes of failed polls/);
    expect(lines(r.json.file)).toHaveLength(3);
  });

  it("prints a progress line a minute on stderr; stdout stays the JSON summary", async () => {
    await addDev();
    const r = await h.plog(["tail", "dev", "-c", "am-core", "--duration", "65s"], {
      tenant: fakeTenant({ tail: [batch1] }),
      io: clock(),
    });
    expect(r.err).toMatch(/^\d\d:\d\d am-core 3 \| dup 0$/m);
    expect(r.json.total).toBe(3);
  });

  it("--echo prints events as sent, masked with --mask; the file is never masked", async () => {
    await addDev();
    const secret: FakeEvent = {
      ...amAccess("2026-12-21T17:59:58Z"),
      payload: {
        userId: "pat@example.com",
        http: { request: { headers: { authorization: ["Bearer abcdefghijklmnop"] } } },
      },
    };
    const argv = ["tail", "dev", "-c", "am-access", "--duration", "1s", "--echo"];
    const masked = await h.plog([...argv, "--mask"], {
      tenant: fakeTenant({ tail: [[secret]] }),
      io: clock(),
    });
    expect(masked.out).toContain('"userId":"<email>"');
    expect(masked.out).toContain('"authorization":["<masked>"]');
    expect(masked.out).not.toContain("abcdefghijklmnop");
    // stdout is only the event stream; the summary is on stderr.
    expect(masked.out.trimEnd().split("\n")).toHaveLength(1);
    const file = readFileSync(join(h.home, JSON.parse(masked.err).file), "utf8");
    expect(file).toContain("pat@example.com");
    const raw = await h.plog(argv, { tenant: fakeTenant({ tail: [[secret]] }), io: clock() });
    expect(raw.out).toBe(`${JSON.stringify(secret)}\n`);
  });

  it("refuses --mask without --echo", async () => {
    const r = await h.plog(["tail", "dev", "-c", "am-core", "--mask"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("try:  plog tail dev -c am-core --echo --mask");
  });

  it("says how many events are from before it started, and that some of those are missing", async () => {
    await addDev();
    const at = (s: number) => new Date(Date.parse(TEST_NOW) + s * 1000).toISOString();
    const first = [-28, -11, -3, 1].map((s) => amCore(at(s), "INFO"));
    const run = (tail: FakeEvent[][]) =>
      h.plog(["tail", "dev", "-c", "am-core", "--duration", "6s"], {
        tenant: fakeTenant({ tail }),
        io: clock(),
      });
    const r = await run([first, [amCore(at(4), "INFO")]]);
    expect(r.json).toMatchObject({
      total: 5,
      before_start: { events: 3, from: at(-28), complete: false },
    });
    expect((await run([[amCore(at(1), "INFO")]])).json.before_start).toBeNull();
  });

  it("--split-noise moves the noise list's loggers to <file>.noise.jsonl", async () => {
    await addDev();
    const noisy = series(2, (t) => amCore(t, "DEBUG", BUILT_IN_NOISE[0]), 0);
    const r = await h.plog(
      ["tail", "dev", "-c", "am-core", "--duration", "1s", "--split-noise", "-o", "live.jsonl"],
      {
        tenant: fakeTenant({ tail: [[...batch1, ...noisy]] }),
        io: clock(),
      },
    );
    expect(r.json).toMatchObject({
      total: 3,
      noise: { events: 2, file: "live.noise.jsonl" },
      file: "live.jsonl",
    });
    expect(lines("live.noise.jsonl")).toHaveLength(2);
  });

  it("sends --level and -q to the tenant", async () => {
    await addDev();
    const tenant = fakeTenant({ tail: [batch1] });
    await h.plog(
      [
        "tail",
        "dev",
        "-c",
        "am-core",
        "--duration",
        "1s",
        "--level",
        "warn",
        "-q",
        '/payload/logger co "Widget"',
      ],
      { tenant, io: clock() },
    );
    const poll = tenant.requests.find((q) => new URL(q.url).pathname === "/monitoring/logs/tail");
    const sent = new URL(poll?.url as string).searchParams.get("_queryFilter");
    expect(sent).toMatch(/^\(\/payload\/logger co "Widget"\) and \(.*\/payload\/level eq "WARN"/);
  });

  it("says a poll that came back full may have missed events", async () => {
    await addDev();
    const full = series(15_000, (t) => amCore(t, "INFO"), 0, 0.001);
    const r = await h.plog(["tail", "dev", "-c", "am-core", "--duration", "1s"], {
      tenant: fakeTenant({ tail: [full] }),
      io: clock(),
    });
    expect(r.json.gaps).toEqual([
      expect.objectContaining({ why: expect.stringMatching(/maximum \(15,000 events\)/) }),
    ]);
  });
});
