import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ago,
  amBoot,
  amMessage,
  type FakeEvent,
  idmConfig,
  idmReady,
  jsonl,
  request,
  series,
  split,
  treeLogin,
} from "../fixtures/logs";
import { fakeTenant, LOG_KEY_ID, LOG_SECRET, PLATFORM } from "../fixtures/tenant";
import { slashes, TEST_NOW } from "../helpers";
import { useHarness } from "./harness";

const h = useHarness();
beforeEach(async () => {
  const argv = ["conn", "add", "dev", "--platform", PLATFORM, "--log-api-key", LOG_KEY_ID];
  await h.plog([...argv, "--log-api-secret", LOG_SECRET]);
});
const read = (p: string) => readFileSync(join(h.home, p), "utf8");
const START = Date.parse(TEST_NOW);
/** Seconds after the test's start, as an event's time. */
const later = (s: number) => new Date(START + s * 1000).toISOString();

/** A clock that moves when plog sleeps; `onSleep` sees each new time. */
function clock(onSleep?: (seconds: number) => void) {
  let t = START;
  return {
    now: () => new Date(t),
    sleep: async (ms: number) => {
      t += ms;
      onSleep?.((t - START) / 1000);
    },
  };
}
const error = (t: string, text: string, txid = "tx-1") =>
  amMessage(t, text, { level: "ERROR", logger: "org.example.Widget", txid });
const startup = (t: string) =>
  request(t, "POST", "/environment/startup", "200", { source: "environment-access" });
/** The JSON summary watch prints on stderr. */
const summary = (err: string) =>
  JSON.parse(err.slice(err.indexOf("{\n"), err.lastIndexOf("}") + 1));

describe("plog watch", () => {
  it("prints a line for what is new, keeps the events as sent, and sums up", async () => {
    const old = error(ago(20), "Cannot reach the mail host");
    const first = [error(later(1), "Cannot reach the mail host"), error(later(2), "Widget broke")];
    const second = [
      treeLogin(later(6), "FAILED"),
      treeLogin(later(7), "SUCCESSFUL"),
      idmConfig(later(8), "endpoint/hello", { a: 1 }, { a: 2 }),
    ];
    const tenant = fakeTenant({ events: [old], tail: [first, second] });
    const r = await h.plog(["watch", "dev", "--duration", "70s", "-o", "w"], {
      tenant,
      io: clock(),
    });
    expect(r.code, r.err).toBe(0);
    const lines = r.out.trim().split("\n");
    expect(lines).toEqual([
      expect.stringMatching(/^18:00:02Z NEW {5}am-core ERROR Widget: Widget broke txid tx-1$/),
      expect.stringMatching(/^18:00:08Z CHANGE {2}endpoint hello UPDATE \(\/a\) by /),
      expect.stringMatching(/^18:01:00Z SUM {5}logins FAILED 1, SUCCESSFUL 1 \| errors am-core 2/),
      "18:01:10Z END     70s passed",
    ]);
    expect(read("w/events.jsonl")).toBe(jsonl([...first, ...second]));
    expect(read("w/watch.txt")).toBe(r.out);
    const s = summary(r.err);
    expect(s).toEqual(JSON.parse(read("w/watch.json")));
    expect(s).toMatchObject({
      stopped_by: "duration",
      events: 5,
      counts: { logins: { FAILED: 1, SUCCESSFUL: 1 }, errors: { "am-core": 2 }, new_patterns: 1 },
      backfill: null,
    });
    expect(s.next.join("\n")).toMatch(/plog trace dev tx-1 --from .*\nplog changes dev --from/);
    // The hour before was asked for errors only, and tail for what watch reports.
    const urls = tenant.requests.map((q) => new URL(q.url));
    const before = urls.find((u) => u.pathname === "/monitoring/logs");
    expect(before?.searchParams.get("source")).toBe("am-core,idm-core,idm-access");
    const tail = urls.find((u) => u.pathname.endsWith("/tail"));
    expect(tail?.searchParams.get("_queryFilter")).toContain("AM-TREE-LOGIN-COMPLETED");
  });

  it("--until ends it at once with exit 0, and with exit 1 when time runs out", async () => {
    const tail = [[startup(later(1))], [idmReady(later(6))], [amBoot(later(11))], []];
    const argv = ["watch", "dev", "--until", "restart ready", "--duration", "5m"];
    const met = await h.plog([...argv, "-o", "a"], { tenant: fakeTenant({ tail }), io: clock() });
    expect(met.code, met.err).toBe(0);
    expect(met.out).toMatch(
      /UNTIL {3}met: restart ready, IDM up at 18:00:06Z .*, AM up at 18:00:11Z/,
    );
    expect(summary(met.err)).toMatchObject({ stopped_by: "condition", until: { met: true } });
    expect(summary(met.err).polls).toBeLessThan(8);

    const not = await h.plog([...argv, "-o", "b"], {
      tenant: fakeTenant({ tail: tail.slice(0, 2) }),
      io: clock(),
    });
    expect(not.code).toBe(1);
    expect(not.err).toMatch(/error: --until "restart ready" wasn't met \(5m passed\)/);
    expect(summary(not.err).until).toMatchObject({ met: false });
  });

  it("refuses a condition it doesn't know, or whose source -c leaves out, before any request", async () => {
    const tenant = fakeTenant();
    const typo = await h.plog(["watch", "dev", "--until", "restart redy"], { tenant });
    expect(typo.code).toBe(2);
    expect(typo.err).toMatch(/isn't a condition plog knows/);
    const without = await h.plog(["watch", "dev", "-c", "am-core", "--until", "FAILED>3"], {
      tenant,
    });
    expect(without.code).toBe(2);
    expect(without.err).toMatch(/-c am-core leaves out am-authentication/);
    expect(tenant.requests).toEqual([]);
  });

  it("checks its sources, and a refused key ends it with exit 3 and no stack trace", async () => {
    const typo = await h.plog(["watch", "dev", "-c", "am-cor", "--duration", "5s"], {
      io: clock(),
    });
    expect(typo.code).toBe(2);
    expect(typo.err).toMatch(/plog watch dev -c am-core/);
    const env = { PLOG_DEV_LOG_API_SECRET: "not-the-one" };
    const refused = await h.plog(["watch", "dev", "--duration", "5s"], { env, io: clock() });
    expect(refused.code, refused.err).toBe(3);
  });

  it("goes on when the hour before can't be read", async () => {
    const tail = [[error(later(1), "Widget broke")]];
    const failures = [{ path: "/monitoring/logs", status: 500, times: 50 }];
    const tenant = fakeTenant({ tail, failures } as Parameters<typeof fakeTenant>[0]);
    const r = await h.plog(["watch", "dev", "--duration", "6s"], { tenant, io: clock() });
    expect(r.code, r.err).toBe(0);
    expect(r.err).toMatch(/warning: .*NEW may name old patterns/);
    expect(r.out).toMatch(/NEW .*Widget broke/);
  });

  it("keeps a condition's events when the user gives their own filter", async () => {
    const tenant = fakeTenant({ tail: [[treeLogin(later(1), "FAILED")]] });
    const q = '/payload/level eq "WARN"';
    const r = await h.plog(
      ["watch", "dev", "-q", q, "--until", "FAILED>0", "--duration", "1m", "--no-baseline"],
      { tenant, io: clock() },
    );
    expect(r.code, r.err).toBe(0);
    const tail = tenant.requests
      .map((x) => new URL(x.url))
      .find((u) => u.pathname.endsWith("/tail"));
    expect(tail?.searchParams.get("_queryFilter")).toBe(
      `(${q}) or (/payload/eventName eq "AM-TREE-LOGIN-COMPLETED")`,
    );
  });

  it("masks what it prints, unless --no-mask, and never the events", async () => {
    const tail = [[error(later(1), "No account for sam@example.com")]];
    const argv = ["watch", "dev", "--duration", "6s", "-q", "/payload/level pr", "-o", "m"];
    const io = clock();
    const r = await h.plog(argv, { tenant: fakeTenant({ tail }), io });
    expect(r.out).not.toContain("sam@example.com");
    expect(read("m/events.jsonl")).toContain("sam@example.com");
  });

  it("plays a finished file through by its own times", async () => {
    const events: FakeEvent[] = [];
    for (let m = 60; m > 0; m -= 2) {
      events.push(treeLogin(ago(m), m <= 40 && m > 10 ? "FAILED" : "SUCCESSFUL"));
    }
    h.write("saved.jsonl", jsonl(events));
    const r = await h.plog(["watch", "--in", "saved.jsonl", "--every", "1h", "-o", "p"]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/LOGINS {2}no SUCCESSFUL for 1\dm/);
    expect(r.out).toMatch(/LOGINS {2}working again after 32m \(15 others came meanwhile\)/);
    expect(r.out).toMatch(/END {5}end of the file\n$/);
    const until = ["watch", "--in", "saved.jsonl", "--until", "no SUCCESSFUL for 10m", "-o", "q"];
    const stopped = await h.plog(until);
    expect(stopped.code).toBe(0);
    expect(summary(stopped.err).to).toMatch(/^2026-12-21T17:29/); // last login 17:18, +10m, +1m
    expect(r.tenant.requests).toEqual([]);
  });

  it("follows a file another run writes: what is in it is known, and it ends with that run", async () => {
    const known = error(ago(5), "Widget broke");
    h.write("live.jsonl", jsonl([known]));
    h.write("baseline.jsonl", jsonl([error(ago(50), "Cannot reach the mail host")]));
    const path = join(h.home, "live.jsonl");
    const note = (renewed: string) =>
      h.write(
        "live/dev-x.json",
        JSON.stringify({
          conn: "dev",
          command: "tail",
          sources: ["am-core"],
          filter: null,
          file: path,
          started: ago(10),
          renewed,
        }),
      );
    note(TEST_NOW);
    const io = clock((s) => {
      if (s === 5) {
        const more = [
          error(later(4), "Widget broke"),
          error(later(4), "Cannot reach the mail host"),
          error(later(4), "Something new"),
        ];
        appendFileSync(path, jsonl(more));
      }
      if (s === 20) note(ago(60)); // the writer is gone
    });
    const r = await h.plog(["watch", "--in", "live.jsonl", "-o", "f"], { io });
    expect(r.code, r.err).toBe(0);
    expect(r.err).toMatch(/following live\.jsonl: 2 patterns known/);
    expect(r.out.match(/NEW.*/g)).toEqual([expect.stringMatching(/Something new/)]);
    expect(r.out).toMatch(/END {5}the run that wrote the file ended/);
  });
});

describe("a change stored in two entries (ADR 0027)", () => {
  const big = (at: string) =>
    idmConfig(at, "repo.ds", { a: 1, big: "x".repeat(300) }, { a: 2, big: "x".repeat(300) });
  const changed = expect.stringMatching(/idm-config repo\.ds UPDATE|repo\.ds UPDATE/);

  it("is one CHANGE line in a file played through, and in one still being written", async () => {
    h.write("done.jsonl", jsonl([error(ago(9), "x"), ...split(big(ago(8))), error(ago(7), "y")]));
    const played = await h.plog(["watch", "--in", "done.jsonl", "-c", "am-core,idm-config"]);
    expect(played.code, played.err).toBe(0);
    expect(played.out.match(/CHANGE.*/g)).toEqual([changed]);

    const path = h.write("live.jsonl", jsonl([error(ago(5), "x")]));
    const note = (renewed: string) =>
      h.write(
        "live/dev-x.json",
        JSON.stringify({
          conn: "dev",
          command: "tail",
          sources: ["idm-config"],
          filter: null,
          file: path,
          started: ago(10),
          renewed,
        }),
      );
    note(TEST_NOW);
    const [first, second] = split(big(later(4)));
    const io = clock((s) => {
      // The halves arrive in two reads of the file.
      if (s === 5) appendFileSync(path, jsonl([first]));
      if (s === 10) appendFileSync(path, jsonl([second]));
      if (s === 25) note(ago(60));
    });
    const argv = ["watch", "--in", "live.jsonl", "-c", "am-core,idm-config"];
    const followed = await h.plog(argv, { io });
    expect(followed.out.match(/CHANGE.*/g)).toEqual([changed]);
  });

  it("is a CHANGE line live too, when every event is asked for", async () => {
    const [first, second] = split(big(later(4)));
    const tenant = fakeTenant({ tail: [[first], [second]] });
    const argv = ["watch", "dev", "-c", "idm-config", "--level", "all", "--duration", "1m"];
    const r = await h.plog([...argv, "-o", "w"], { tenant, io: clock() });
    expect(r.code, r.err).toBe(0);
    expect(r.out.match(/CHANGE.*/g)).toEqual([changed]);
    expect(read("w/events.jsonl").trim().split("\n")).toHaveLength(2);
  });

  it("is in incident's findings as the last change before the first failure", async () => {
    const logins: FakeEvent[] = [];
    for (let m = 235; m > 5; m -= 5) {
      logins.push(treeLogin(ago(m), m <= 90 && m > 30 ? "FAILED" : "SUCCESSFUL"));
    }
    const small = idmConfig(ago(130), "endpoint/hello", { a: 1 }, { a: 2 });
    const tenant = fakeTenant({ events: [...logins, small, ...split(big(ago(95)))] });
    const r = await h.plog(["incident", "dev", "--since", "2h", "-o", "i"], { tenant });
    expect(r.code, r.err).toBe(0);
    expect(r.json.findings[1].finding).toMatch(/^The last change before .* 5m earlier.*repo\.ds/);
    expect(r.json.joined).toBe(1);
  });
});

describe("one tail, many readers", () => {
  it("notes a running tail, warns a second one, and cleans up after itself", async () => {
    let during: string[] = [];
    let second: Promise<{ err: string }> | undefined;
    const io = clock(() => {
      during = readdirSync(join(h.home, "live"));
      second ??= h.plog(["tail", "dev", "-c", "am-core", "--duration", "5s", "-o", "b.jsonl"], {
        io: clock(),
      });
    });
    const argv = ["tail", "dev", "-c", "am-core", "--duration", "30s", "-o", "a.jsonl"];
    const r = await h.plog(argv, { io });
    expect(r.code, r.err).toBe(0);
    expect(during).toHaveLength(1);
    expect((await second)?.err).toMatch(
      /warning: plog tail already reads dev \(am-core\) into a\.jsonl.*\n {2}plog watch --in a\.jsonl/,
    );
    expect(readdirSync(join(h.home, "live"))).toEqual([]);
  });
});

describe("--backfill", () => {
  const all = series(6, (t) => amMessage(t, `m ${t}`, { level: "ERROR" }), 0, 2).map((e, i) => ({
    ...e,
    timestamp: later(1 + i),
  }));

  it("waits for late events, then adds only those tail missed, to a file of their own", async () => {
    const tenant = fakeTenant({
      events: all,
      tail: [[], all.slice(0, 2), all.slice(3, 5)],
      clock: () => START + 3_600_000,
    });
    const slept: number[] = [];
    const io = clock((s) => slept.push(s));
    const argv = ["tail", "dev", "-c", "am-core", "--duration", "15s", "--backfill"];
    const r = await h.plog([...argv, "-o", "t.jsonl"], { tenant, io });
    expect(r.code, r.err).toBe(0);
    expect(read("t.jsonl")).toBe(jsonl([...all.slice(0, 2), ...all.slice(3, 5)]));
    expect(read("t.late.jsonl")).toBe(jsonl([all[2] as FakeEvent, all[5] as FakeEvent]));
    expect(r.json).toMatchObject({ total: 4, backfill: { events: 2, skipped: 1, stored: 6 } });
    expect(slept.at(-1)).toBe(15 + 180);
  });

  it("watch counts them in, and a condition they meet counts as met", async () => {
    const tenant = fakeTenant({ events: all, clock: () => START + 3_600_000 });
    const argv = ["watch", "dev", "--duration", "10s", "--until", "errors>5", "--no-baseline"];
    const r = await h.plog([...argv, "--backfill", "-o", "w"], { tenant, io: clock() });
    expect(r.code, r.err).toBe(0);
    expect(slashes(r.out)).toMatch(
      /LATE {4}6 of 6 stored events had not reached tail \(0 skipped, the others too recent\), now in w\/late\.jsonl/,
    );
    expect(r.out).toMatch(/UNTIL {3}met: errors>5/);
  });
});

describe("plog watch in a storm of new errors", () => {
  /** 12 new patterns at once, the last with an exception; one more a minute later. */
  const words = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima".split(
    " ",
  );
  const storm = words.map((w, i) =>
    i === 11
      ? amMessage(later(2), `${w} ${w} ${w}`, {
          level: "ERROR",
          exception: "java.io.IOException: disk full",
        })
      : error(later(2), `${w} ${w} ${w}`),
  );

  it("prints 5 a minute, those with an exception first, then a count; watch.txt has all", async () => {
    const quiet: FakeEvent[][] = Array.from({ length: 13 }, () => []);
    const tail = [storm, ...quiet, [error(later(66), "mike mike mike")]];
    const argv = ["watch", "dev", "--duration", "90s", "-o", "w", "--no-baseline"];
    const r = await h.plog(argv, { tenant: fakeTenant({ tail }), io: clock() });
    expect(r.code, r.err).toBe(0);
    const fresh = r.out.split("\n").filter((l) => l.includes(" NEW "));
    expect(fresh).toHaveLength(7);
    expect(fresh.slice(0, 5).join("\n")).toContain("disk full");
    expect(fresh.slice(0, 5).join("\n")).toContain("alpha");
    expect(slashes(fresh[5] as string)).toMatch(
      /NEW {5}7 more new patterns since 18:00:0\dZ, in w\/watch\.txt$/,
    );
    expect(fresh[6]).toContain("mike");
    const all = read("w/watch.txt")
      .split("\n")
      .filter((l) => l.includes(" NEW "));
    expect(all).toHaveLength(13);
    expect(all.join("\n")).not.toContain("more new patterns");
    expect(summary(r.err).counts.new_patterns).toBe(13);
  });

  it("counts what it held back also when it ends within the minute, and --until sees all", async () => {
    const argv = ["watch", "dev", "--duration", "20s", "-o", "w", "--no-baseline"];
    const r = await h.plog(argv, { tenant: fakeTenant({ tail: [storm] }), io: clock() });
    expect(r.out).toContain("7 more new patterns");
    const until = await h.plog([...argv, "--until", "new>10"], {
      tenant: fakeTenant({ tail: [storm] }),
      io: clock(),
    });
    expect(until.code, until.err).toBe(0);
    expect(until.out).toMatch(/UNTIL {3}met: new>10/);
  });
});

describe("plog mark", () => {
  it("names a moment that --from and --to take, the latest of a name", async () => {
    const at = (t: string) => ({ io: { now: () => new Date(t) } });
    await h.plog(["mark", "step 3"], at(ago(50)));
    const again = await h.plog(["mark", "step 3"], at(ago(30)));
    expect(again.json).toMatchObject({ label: "step 3", use: "--from 'mark:step 3'" });
    expect(Date.parse(again.json.was)).toBe(Date.parse(ago(50)));
    await h.plog(["mark", "done"], at(ago(20)));
    const events = [40, 25, 10].map((m) => error(ago(m), "x"));
    const window = ["--from", "mark:step 3", "--to", "mark:done"];
    for (const command of [
      ["search", "dev", "-c", "am-core"],
      ["patterns", "dev", "-c", "am-core"],
    ]) {
      const r = await h.plog([...command, ...window], { tenant: fakeTenant({ events }) });
      expect(r.code, r.err).toBe(0);
      expect(r.json.events).toBe(1);
      expect(Date.parse(r.json.window.from)).toBe(Date.parse(ago(30)));
    }
  });

  it('mark:step-3 finds "step 3", unless two labels look alike', async () => {
    await h.plog(["mark", "step 3"], { io: { now: () => new Date(ago(30)) } });
    const argv = ["search", "dev", "-c", "am-core", "--from", "mark:step-3", "--to", ago(5)];
    const r = await h.plog(argv, { tenant: fakeTenant({ events: [] }) });
    expect(r.code, r.err).toBe(0);
    expect(Date.parse(r.json.window.from)).toBe(Date.parse(ago(30)));
    // An exact label wins; of two that only look alike plog picks none.
    await h.plog(["mark", "step-3"], { io: { now: () => new Date(ago(20)) } });
    const exact = await h.plog(argv, { tenant: fakeTenant({ events: [] }) });
    expect(Date.parse(exact.json.window.from)).toBe(Date.parse(ago(20)));
    const other = argv.map((a) => (a === "mark:step-3" ? "mark:step - 3" : a));
    const vague = await h.plog(other, { tenant: fakeTenant({ events: [] }) });
    expect([vague.code, vague.err]).toEqual([2, expect.stringContaining("there is no mark")]);
  });

  it("an unknown mark is a usage error that lists the marks", async () => {
    await h.plog(["mark", "start"]);
    const r = await h.plog([
      "stats",
      "dev",
      "-c",
      "am-core",
      "--from",
      "mark:strat",
      "--to",
      "mark:start",
    ]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/there is no mark "strat" \(did you mean start\?\)/);
    expect(existsSync(join(h.home, "plog-out", "marks.jsonl"))).toBe(true);
  });

  it("PLOG_MARKS shares them between folders", async () => {
    const env = { PLOG_MARKS: join(h.home, "shared.jsonl") };
    await h.plog(["mark", "a"], { env });
    expect(read("shared.jsonl")).toContain('"label":"a"');
  });
});

describe("plog incident", () => {
  const outage = (): FakeEvent[] => {
    const events: FakeEvent[] = [];
    for (let m = 235; m > 5; m -= 5) {
      events.push(treeLogin(ago(m), m <= 90 && m > 30 ? "FAILED" : "SUCCESSFUL"));
    }
    return [
      ...events,
      error(ago(150), "old trouble"),
      error(ago(100), "old trouble"),
      error(ago(88), "NullPointerException for sam@example.com"),
      idmConfig(ago(130), "endpoint/hello", { a: 1 }, { a: 2 }),
      startup(ago(38)),
      idmReady(ago(34)),
      request(ago(80), "GET", "/openidm/x", "500", { source: "idm-access" }),
    ];
  };

  it("reports the outage, what changed before the window, new errors, and writes the report", async () => {
    const tenant = fakeTenant({ events: outage() });
    const r = await h.plog(["incident", "dev", "--since", "2h", "-o", "i"], { tenant });
    expect(r.code, r.err).toBe(0);
    const said = r.json.findings.map((f: { finding: string }) => f.finding);
    expect(said[0]).toMatch(/^No successful login after .* \(1h5m\): 12 failed/);
    expect(said[1]).toMatch(
      /^The last change before the first failure was 40m earlier.*endpoint hello/,
    );
    expect(said.join("\n")).toMatch(/2 error patterns in the window, 1 not seen in the 2h before/);
    expect(said.join("\n")).toMatch(/IDM answered 1 request with a 5xx/);
    expect(r.json.findings[0].see).toMatch(/^plog stats dev --preset logins --from .* --to /);
    expect(r.json).toMatchObject({ outages: [{ failed: 12 }], error_patterns: { all: 2, new: 1 } });
    const report = read("i/report.md");
    for (const part of [
      "## Findings",
      "## Timeline",
      "## Logins",
      "## Error patterns",
      "## IDM 5xx",
    ])
      expect(report).toContain(part);
    // A person in a pattern stands for the part that differs.
    expect(report).toContain("NullPointerException for <email>");
    const hidden = await h.plog(["incident", "dev", "--since", "2h", "-o", "i2", "--mask"], {
      tenant: fakeTenant({ events: outage() }),
    });
    expect(read("i2/report.md") + hidden.out).not.toContain("sam@example.com");
    expect(read("i/am-errors.jsonl")).toContain("sam@example.com");
    // Every command it suggests can be run as it is.
    for (const f of r.json.findings.filter((x: { see?: string }) => x.see)) {
      const argv = f.see.split(" ").slice(1);
      const again = await h.plog(argv, { tenant: fakeTenant({ events: outage() }) });
      expect(again.code, `${f.see}\n${again.err}`).toBe(0);
    }
  });

  it("says that its errors are a sample when there are too many", async () => {
    const many = Array.from({ length: 30 }, (_, i) => error(ago(100 - i), "noise"));
    const argv = ["incident", "dev", "--since", "2h", "--max-events", "10"];
    const r = await h.plog(argv, { tenant: fakeTenant({ events: many }) });
    expect(r.json).toMatchObject({ truncated: true, reason: expect.stringMatching(/^am-errors/) });
    expect(JSON.stringify(r.json.findings)).toMatch(/AM logged too many errors .* a sample/);
    expect(
      (await h.plog([...argv, "--strict"], { tenant: fakeTenant({ events: many }) })).code,
    ).toBe(5);
  });

  describe("on a tenant with too many errors to read (ADR 0033)", () => {
    /** 26,000 errors in the 2 hours, logins that stop 25 minutes ago, and why. */
    const storm = () => {
      const events: FakeEvent[] = series(26_000, (t) => error(t, "Mapping is not ready"), 5, 0.27);
      for (let m = 235; m > 0; m -= 1) {
        events.push(treeLogin(ago(m), m <= 25 ? "FAILED" : "SUCCESSFUL"));
      }
      events.push(
        amMessage(ago(24, 30), "Cannot reach the user store", {
          level: "ERROR",
          exception: "java.net.ConnectException: Connection refused",
        }),
        idmConfig(ago(40), "endpoint/hello", { a: 1 }, { a: 2 }),
      );
      return events;
    };

    it("finds the outage first and reads the errors around its start whole", async () => {
      const tenant = fakeTenant({ events: storm() });
      const r = await h.plog(["incident", "dev", "--since", "2h", "-o", "b"], { tenant });
      expect(r.code, r.err).toBe(0);
      const said = r.json.findings.map((f: { finding: string }) => f.finding).join("\n");
      expect(said).toMatch(/1 error pattern first seen around then: .*Cannot reach the user store/);
      expect(said).toMatch(/AM logged .*: those around the start of the outage are complete/);
      expect(r.json).toMatchObject({
        truncated: true,
        reason:
          "am-errors.jsonl: too many errors: a sample, but for those around the start of the outage",
      });
      expect(r.json.timeline.join("\n")).toContain("Cannot reach the user store");

      const times = read("b/am-errors.jsonl")
        .trim()
        .split("\n")
        .map((l) => Date.parse(JSON.parse(l).timestamp));
      expect(times).toEqual([...times].sort((x, y) => x - y));
      // The last good login was 26 minutes ago, the first failure 25: 31 to 15 minutes ago.
      const inSpan = (list: number[]) =>
        list.filter((t) => t >= Date.parse(ago(31)) && t < Date.parse(ago(15))).length;
      const all = storm()
        .filter((e) => e.source === "am-core")
        .map((e) => Date.parse(e.timestamp));
      expect(inSpan(times)).toBe(inSpan(all));
      expect(times.length).toBeLessThan(all.length);
      // And the sample reaches both ends of the window.
      expect(times[0]).toBeLessThan(Date.parse(ago(115)));
      expect(times.at(-1)).toBeGreaterThan(Date.parse(ago(8)));
    });

    it("reads a saved file whole", async () => {
      writeFileSync(join(h.home, "storm.jsonl"), jsonl(storm()));
      const argv = [
        "incident",
        "--in",
        "storm.jsonl",
        "--from",
        ago(120),
        "--to",
        ago(0),
        "-o",
        "f",
      ];
      const r = await h.plog(argv);
      expect(r.code, r.err).toBe(0);
      expect(r.json.truncated).toBe(false);
      expect(JSON.stringify(r.json.findings)).toContain("Cannot reach the user store");
    });
  });

  it("a run's folder is read without what was only for comparison", async () => {
    h.write("run/events.jsonl", jsonl([error(ago(10), "a")]));
    h.write("run/baseline.jsonl", jsonl([error(ago(70), "b")]));
    h.write("run/am-errors-before.jsonl", jsonl([error(ago(80), "c")]));
    expect((await h.plog(["stats", "--in", "run"])).json.events).toBe(1);
  });

  it("works on a saved folder", async () => {
    writeFileSync(join(h.home, "all.jsonl"), jsonl(outage()));
    const r = await h.plog(["incident", "--in", "all.jsonl", "-o", "s"]);
    expect(r.code, r.err).toBe(0);
    expect(r.json.outages).toHaveLength(1);
    expect(r.json.findings[0].see).toBeUndefined();
    expect(r.tenant.requests).toEqual([]);
  });
});
