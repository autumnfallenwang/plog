import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { splitCommandLine } from "../../src/cli/argv";
import {
  ago,
  amAccess,
  amBoot,
  amConfig,
  amMessage,
  type FakeEvent,
  idmConfig,
  idmCore,
  idmReady,
  jsonl,
  moduleLogin,
  recordChange,
  request,
  scheduledTask,
  series,
  sessionCreated,
  split,
  sync,
  treeLogin,
} from "../fixtures/logs";
import { fakeTenant, LOG_KEY_ID, LOG_SECRET, PLATFORM } from "../fixtures/tenant";
import { useHarness } from "./harness";

const h = useHarness();
beforeEach(async () => {
  const argv = ["conn", "add", "dev", "--platform", PLATFORM, "--log-api-key", LOG_KEY_ID];
  await h.plog([...argv, "--log-api-secret", LOG_SECRET]);
});
const file = (p: string) => readFileSync(join(h.home, p), "utf8");
const byTime = (events: FakeEvent[]) =>
  [...events].sort((a, b) => a.timestamp.localeCompare(b.timestamp));

/** Six hours of logins; between 3 h and 2 h ago nobody gets in, though machines still do. */
function outage(): FakeEvent[] {
  const events: FakeEvent[] = [];
  for (let m = 360; m > 5; m -= 5) {
    events.push(moduleLogin(ago(m, 1)));
    const down = m <= 180 && m > 120;
    events.push(treeLogin(ago(m), down ? "FAILED" : "SUCCESSFUL", m % 10 ? "Login" : "Reset"));
  }
  return byTime(events);
}

describe("plog stats", () => {
  it("logins: counts journeys, not machine logins, and finds the outage", async () => {
    const tenant = fakeTenant({ events: outage() });
    const r = await h.plog(["stats", "dev", "--preset", "logins", "--since", "6h", "-o", "out"], {
      tenant,
    });
    expect(r.code, r.err).toBe(0);
    expect(r.json.groups).toEqual({ SUCCESSFUL: 59, FAILED: 12 });
    expect(r.json.events).toBe(71);
    expect(r.json.by).toBe("10m");
    expect(Object.values(r.json.buckets)).toContainEqual({ FAILED: 2 });
    expect(r.json.anomalies[0]).toMatchObject({ kind: "no_good_result" });
    expect(r.json.anomalies[0].message).toBe("no SUCCESSFUL for 1h5m while 12 others came");
    expect(r.json.next[0]).toMatch(
      /^plog patterns dev -c am-core --level error --from .* --baseline 1h$/,
    );
    const q = tenant.requests.at(-1)?.url ?? "";
    expect(decodeURIComponent(q)).toContain("AM-TREE-LOGIN-COMPLETED");
    const table = JSON.parse(file("out/stats.json"));
    expect(table.groups).toEqual([
      { value: "SUCCESSFUL", count: 59 },
      { value: "FAILED", count: 12 },
    ]);
    expect(file("out/events.jsonl").trim().split("\n")).toHaveLength(71);
  });

  it("reads a saved file the same way, without a request", async () => {
    const tenant = fakeTenant({ events: [] });
    h.write("saved/events.jsonl", jsonl(outage()));
    const r = await h.plog(
      [
        "stats",
        "--in",
        "saved",
        "--preset",
        "logins",
        "--group",
        "result,entries/info/treeName",
        "--by",
        "1h",
      ],
      { tenant },
    );
    expect(r.code, r.err).toBe(0);
    expect(tenant.requests).toHaveLength(0);
    expect(r.json).toMatchObject({ in: "saved", window: null, events: 71, by: "1h" });
    expect(Object.keys(r.json.groups)).toContain("FAILED | Reset");
    expect(r.json.anomalies.map((a: { kind: string }) => a.kind)).toContain("no_good_result");
    expect(r.json.files.events).toBe("saved");
  });

  it("idm-traffic leaves scheduled tasks out", async () => {
    const events = byTime([
      ...series(20, (t) => scheduledTask(t)),
      ...series(3, (t) => request(t, "GET", "/openidm/info/ping", "200"), 9),
      ...series(2, (t) => request(t, "POST", "/openidm/managed/x", "500"), 8),
    ]);
    const r = await h.plog(["stats", "dev", "--preset", "idm-traffic", "--since", "1h"], {
      tenant: fakeTenant({ events }),
    });
    expect(r.json.groups).toEqual({ "GET | 200": 3, "POST | 500": 2 });
  });

  it("shows the largest groups and adds the rest up", async () => {
    const events = series(12, (t, i) => amMessage(t, "m", { logger: `L${Math.floor(i / 2)}` }));
    const r = await h.plog(
      ["stats", "dev", "-c", "am-core", "--since", "1h", "--group", "logger", "--top", "2"],
      { tenant: fakeTenant({ events }) },
    );
    expect(Object.keys(r.json.groups)).toEqual(["L0", "L1", "(other)"]);
    expect(r.json.groups["(other)"]).toBe(8);
    expect(r.out.length).toBeLessThan(8000);
  });

  it("prints values as they are, and --mask hides them (ADR 0032)", async () => {
    const events = series(2, (t) => treeLogin(t, "FAILED"));
    const argv = [
      "stats",
      "dev",
      "-c",
      "am-authentication",
      "--since",
      "1h",
      "--group",
      "principal",
    ];
    const plain = await h.plog(argv, { tenant: fakeTenant({ events }) });
    expect(plain.json.groups).toEqual({ "demo@example.com": 2 });
    const masked = await h.plog([...argv, "--mask"], { tenant: fakeTenant({ events }) });
    expect(masked.json.groups).toEqual({ "<email>": 2 });
    const gone = await h.plog([...argv, "--no-mask"], { tenant: fakeTenant({ events }) });
    expect(gone.code).toBe(2);
    expect(gone.err).toContain("there is no --no-mask");
    expect(gone.err).toContain(
      "try:  plog stats dev -c am-authentication --since 1h --group principal\n",
    );
  });

  it("takes presets from presets.yaml, and names them when one is mistyped", async () => {
    h.write(
      "presets.yaml",
      'presets:\n  widgets:\n    sources: am-core\n    group: [logger]\n    query: /payload/level eq "ERROR"\n',
    );
    const events = series(4, (t, i) => amMessage(t, "m", { level: i % 2 ? "ERROR" : "INFO" }));
    const r = await h.plog(["stats", "dev", "--preset", "widgets", "--since", "1h"], {
      tenant: fakeTenant({ events }),
    });
    expect(r.json.groups).toEqual({ "org.example.am.Widget": 2 });
    const typo = await h.plog(["stats", "dev", "--preset", "login", "--since", "1h"]);
    expect(typo.code).toBe(2);
    expect(typo.err).toContain("did you mean logins?");
    expect(typo.err).toContain("widgets");
    h.write("presets.yaml", "presets:\n  widgets:\n    group: logger\n");
    const broken = await h.plog(["stats", "dev", "--preset", "logins", "--since", "1h"]);
    expect(broken.code).toBe(2);
    expect(broken.err).toContain("widgets needs sources");
  });

  it("says what is missing: a profile or --in, a source, a window", async () => {
    const none = await h.plog(["stats", "--preset", "logins"]);
    expect([none.code, none.err]).toEqual([2, expect.stringContaining("--in")]);
    const both = await h.plog(["stats", "dev", "--in", "x.jsonl", "--group", "level"]);
    expect(both.err).toContain("not both");
    const source = await h.plog(["stats", "dev", "--since", "1h"]);
    expect(source.err).toContain("needs -c");
    const window = await h.plog(["stats", "dev", "--preset", "logins"]);
    expect(window.err).toContain("stats needs a time window");
    const gone = await h.plog(["stats", "--in", "nope.jsonl"]);
    expect([gone.code, gone.err]).toEqual([2, expect.stringContaining("no such file")]);
  });

  it("counts what it read when it stops early, and --strict makes that exit 5", async () => {
    const tenant = fakeTenant({ events: series(30, (t) => amAccess(t)) });
    const argv = ["stats", "dev", "-c", "am-access", "--since", "1h", "--max-events", "10"];
    const r = await h.plog([...argv, "--strict"], { tenant });
    expect(r.code).toBe(5);
    expect(r.json).toMatchObject({ events: 10, truncated: true });
  });
});

describe("plog patterns", () => {
  const before = series(6, (t, i) => amMessage(t, `Session ${i} not found`), 70, 60);
  const during = byTime([
    ...series(8, (t, i) => amMessage(t, `Session ${i + 50} not found`), 10, 60),
    ...series(
      3,
      (t, i) =>
        amMessage(t, `Script 'S${i}' terminated with an exception in the node`, {
          exception:
            "javax.script.ScriptException: x\n\tat a\nCaused by: java.net.ConnectException: refused",
          txid: `tx-${i}`,
        }),
      12,
      60,
    ),
  ]);

  it("counts templates and marks the ones the baseline doesn't have", async () => {
    const tenant = fakeTenant({ events: byTime([...before, ...during]) });
    const r = await h.plog(
      [
        "patterns",
        "dev",
        "-c",
        "am-core",
        "--level",
        "error",
        "--since",
        "30m",
        "--baseline",
        "1h",
        "-o",
        "p",
      ],
      { tenant },
    );
    expect(r.code, r.err).toBe(0);
    expect(r.json).toMatchObject({ events: 11, messages: 11, patterns: 2, top_covers: "100%" });
    expect(r.json.top[0]).toMatchObject({
      count: 8,
      baseline: 6,
      template: "Session <n> not found",
    });
    expect(r.json.top[1]).toMatchObject({
      count: 3,
      baseline: 0,
      new: true,
      template: "Script <*> terminated with an exception in the node",
      cause: "java.net.ConnectException: refused",
      txid: "tx-0",
    });
    expect(r.json.vs_baseline).toMatchObject({ messages: 6, new: 1, gone: 0 });
    expect(r.json.next[0]).toContain("tx-0");
    expect(file("p/baseline.jsonl").trim().split("\n")).toHaveLength(6);
    expect(JSON.parse(file("p/patterns.json")).patterns).toHaveLength(2);
  });

  it("names new patterns that are too rare for the top list", async () => {
    h.write("then.jsonl", jsonl(before));
    h.write("now.jsonl", jsonl(during));
    const r = await h.plog([
      "patterns",
      "--in",
      "now.jsonl",
      "--baseline",
      "then.jsonl",
      "--top",
      "1",
    ]);
    expect(r.json.top).toHaveLength(1);
    expect(r.json.also_new).toHaveLength(1);
    expect(r.json.also_new[0].template).toContain("Script <*>");
  });

  describe("a baseline too busy to read whole (ADR 0029)", () => {
    const argv = ["patterns", "dev", "-c", "am-core", "--level", "error", "--since", "30m"];
    /** An error every 2 seconds for 24 hours, and near the end of each hour one that is rare. */
    const DAY = 24 * 60;
    const busy = byTime([
      ...series((DAY * 60) / 2, (t) => amMessage(t, "Mapping is not ready"), 30, 2),
      ...Array.from({ length: 24 }, (_, i) => amMessage(ago(35 + i * 60), `Nightly job ${i} late`)),
      amMessage(ago(5), "Mapping is not ready"),
      amMessage(ago(4), "Widget broke"),
    ]);
    const asked = (tenant: ReturnType<typeof fakeTenant>) =>
      tenant.requests.filter((q) => q.url.includes("/monitoring/logs?")).map((q) => new URL(q.url));

    it("reads at most 20,000 events, spread over all of it, and says so", async () => {
      const tenant = fakeTenant({ events: busy });
      const r = await h.plog([...argv, "--baseline", "24h", "-o", "b"], { tenant });
      expect(r.code, r.err).toBe(0);
      const lines = file("b/baseline.jsonl").trim().split("\n");
      expect(lines.length).toBeGreaterThan(19_000);
      expect(lines.length).toBeLessThanOrEqual(20_000);
      expect(r.json.vs_baseline).toMatchObject({ sampled: true, truncated: false, new: 1 });
      expect(r.json.vs_baseline.messages).toBe(lines.length);
      expect(r.json.warnings).toContainEqual(
        expect.objectContaining({ code: "baseline_sampled", events: lines.length }),
      );
      expect(r.err).toMatch(/taking up to 1,000 from each of 19 parts/);
      // One page to see the pace, one for each part, and one for the window.
      expect(asked(tenant)).toHaveLength(21);
      // Every hour is in it, in time order, no event twice.
      const times = lines.map((l) => Date.parse(JSON.parse(l).timestamp));
      const start = Date.parse(ago(30)) - DAY * 60_000;
      expect(new Set(times.map((t) => Math.floor((t - start) / 3_600_000))).size).toBe(24);
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(new Set(lines).size).toBe(lines.length);
    });

    it("reads all of it when it fits, page after page as before", async () => {
      const some = byTime([
        ...series(3500, (t) => amMessage(t, "Mapping is not ready"), 31, 1),
        amMessage(ago(4), "Mapping is not ready"),
      ]);
      const tenant = fakeTenant({ events: some });
      const r = await h.plog([...argv, "--baseline", "1h", "-o", "b"], { tenant });
      expect(r.json.vs_baseline).toMatchObject({ messages: 3500, truncated: false, new: 0 });
      expect(r.json.vs_baseline).not.toHaveProperty("sampled");
      expect(JSON.stringify(r.json.warnings)).not.toContain("baseline_sampled");
      expect(asked(tenant)).toHaveLength(5);
    });

    it("isn't called a sample when a burst made it look too long but every part was read", async () => {
      const burst = byTime([
        ...series(1500, (t) => amMessage(t, "Mapping is not ready"), 80, 0.01),
        ...series(40, (t) => amMessage(t, "Nightly job late"), 32, 60),
      ]);
      const tenant = fakeTenant({ events: burst });
      const r = await h.plog([...argv, "--baseline", "1h", "-o", "b"], { tenant });
      expect(r.json.vs_baseline.messages).toBe(1540);
      expect(r.json.vs_baseline).not.toHaveProperty("sampled");
    });

    it("--max-events sets the limit, and a quiet baseline of many days is read whole", async () => {
      const tenant = fakeTenant({ events: busy });
      const small = await h.plog([...argv, "--baseline", "24h", "--max-events", "3000"], {
        tenant,
      });
      expect(small.json.vs_baseline).toMatchObject({ sampled: true, messages: 3000 });
      expect(asked(tenant)).toHaveLength(4);

      const quiet = Array.from({ length: 25 }, (_, d) =>
        amMessage(ago((d + 1) * DAY), "Nightly job late"),
      );
      const calm = await h.plog([...argv, "--baseline", "28d"], {
        tenant: fakeTenant({ events: byTime(quiet) }),
      });
      expect(calm.json.vs_baseline).toMatchObject({ messages: 25, truncated: false });
      expect(calm.json.vs_baseline).not.toHaveProperty("sampled");
    });

    it("asks for no more than 24 hours at once, and says that the rest was left out", async () => {
      const stored = byTime(series(20_000, (t) => amMessage(t, "Mapping is not ready"), 60, 120));
      const tenant = fakeTenant({ events: stored });
      const r = await h.plog([...argv, "--baseline", "27d", "--max-events", "5000"], { tenant });
      expect(r.code, r.err).toBe(0);
      expect(r.json.vs_baseline).toMatchObject({ sampled: true, truncated: false });
      for (const u of asked(tenant)) {
        const from = Date.parse(u.searchParams.get("beginTime") as string);
        const to = Date.parse(u.searchParams.get("endTime") as string);
        expect(to - from).toBeLessThanOrEqual(86_400_000);
      }
    });

    it("says where it stopped when the tenant fails in the middle", async () => {
      let logs = 0;
      const tenant = fakeTenant({ events: busy });
      const fetch: typeof tenant.fetch = async (input, init) =>
        String(input).includes("/monitoring/logs?") && ++logs > 5 && logs < 10
          ? new Response("{}", { status: 503 })
          : tenant.fetch(input, init);
      const r = await h.plog([...argv, "--baseline", "24h"], { tenant: { ...tenant, fetch } });
      expect(r.json.vs_baseline).toMatchObject({ sampled: true, truncated: true, messages: 5000 });
    });

    it("reads a saved file whole", async () => {
      h.write("all.jsonl", jsonl(busy));
      const r = await h.plog([
        "patterns",
        "--in",
        "all.jsonl",
        "--from",
        ago(30),
        "--to",
        ago(0),
        "--baseline",
        "24h",
      ]);
      // The event at the very start of the window belongs to the window.
      expect(r.json.vs_baseline.messages).toBe(43_223);
      expect(r.json.vs_baseline).not.toHaveProperty("sampled");
    });
  });

  it("reads idm-core's text lines as messages, and leaves loggers out", async () => {
    const events = series(5, (t, i) => idmCore(t, i ? "SEVERE" : "INFO", `Task ${i} failed`));
    h.write("idm.jsonl", jsonl(events));
    const r = await h.plog(["patterns", "--in", "idm.jsonl"]);
    expect(r.json).toMatchObject({ events: 10, messages: 5, patterns: 2 });
    expect(r.json.top[0]).toMatchObject({
      count: 4,
      logger: "org.example.idm.Script",
      template: "Task <n> failed",
    });
    const none = await h.plog([
      "patterns",
      "--in",
      "idm.jsonl",
      "--exclude-logger",
      "org.example.*",
    ]);
    expect(none.json).toMatchObject({ messages: 0, left_out: 5, patterns: 0, top: [] });
  });

  it("refuses a baseline it can't place", async () => {
    h.write("a.jsonl", jsonl(during));
    const r = await h.plog(["patterns", "--in", "a.jsonl", "--baseline", "1h"]);
    expect([r.code, r.err]).toEqual([2, expect.stringContaining("has no window")]);
    const missing = await h.plog(["patterns", "--in", "a.jsonl", "--baseline", "nope.jsonl"]);
    expect([missing.code, missing.err]).toEqual([
      2,
      expect.stringContaining("--baseline nope.jsonl"),
    ]);
    const old = await h.plog([
      "patterns",
      "dev",
      "-c",
      "am-core",
      "--since",
      "29d",
      "--baseline",
      "2d",
    ]);
    expect([old.code, old.err]).toEqual([2, expect.stringContaining("30 days")]);
  });

  it("warns about lines that aren't events", async () => {
    h.write("mixed.jsonl", `${jsonl(during)}oops\n`);
    const r = await h.plog(["patterns", "--in", "mixed.jsonl"]);
    expect(r.json.warnings).toMatchObject([{ code: "unreadable_lines", count: 1 }]);
  });
});

describe("plog trace", () => {
  const U = "11111111-2222-4333-8444-555555555555";
  const events = byTime([
    request(ago(20, 0), "POST", "/am/json/authenticate", "401", { txid: `${U}-request-3/0` }),
    amMessage(ago(20, 1), "Node processing failed", { txid: `${U}-request-3/0` }),
    treeLogin(ago(20, 2), "FAILED", "Login", `${U}-request-3/0/1`),
    treeLogin(ago(15), "SUCCESSFUL", "Login", `${U}-request-9/0`),
    treeLogin(ago(15), "SUCCESSFUL", "Other", "99999999-2222-4333-8444-555555555555"),
    ...idmCore(ago(20, 3), "INFO", `sent mail, transaction ${U}-request-3/0/1`),
  ]);

  it("follows the root of the id across AM and IDM, and says how it ended", async () => {
    const tenant = fakeTenant({ events });
    const r = await h.plog(["trace", "dev", `${U}-request-3/0`, "--since", "1h", "-o", "t"], {
      tenant,
    });
    expect(r.code, r.err).toBe(0);
    expect(r.json).toMatchObject({ root: U, ids: 3, events: 5 });
    expect(r.json.by_source).toEqual({
      "am-authentication": 2,
      "idm-access": 1,
      "am-core": 1,
      "idm-core": 1,
    });
    expect(r.json.journeys.map((j: { result: string }) => j.result)).toEqual([
      "FAILED",
      "SUCCESSFUL",
    ]);
    expect(r.json.problems).toMatchObject([{ count: 1, template: "Node processing failed" }]);
    expect(r.json.timeline.join("\n")).toContain("access POST /am/json/authenticate → 401");
    expect(r.json.next[1]).toMatch(/^plog changes dev --from /);
    expect(file("t/timeline.txt").trim().split("\n")).toHaveLength(5);
    expect(file("t/idm-core.jsonl")).toContain("sent mail");
  });

  it("names the message with an exception before the frequent ones, and counts the others", async () => {
    const id = `${U}-request-4/0`;
    const noise = Array.from({ length: 6 }, (_, k) =>
      Array.from({ length: 9 - k }, (_, i) =>
        amMessage(ago(20, 10 + i), "script warning ".repeat(k + 1), { level: "WARNING", txid: id }),
      ),
    ).flat();
    const broken = amMessage(ago(20, 30), "Node processing failed", {
      txid: id,
      exception: "org.example.NodeException: no\nCaused by: java.net.ConnectException: refused",
    });
    const r = await h.plog(["trace", "dev", id, "--since", "1h"], {
      tenant: fakeTenant({ events: byTime([...noise, broken]) }),
    });
    expect(r.json.problems).toHaveLength(5);
    expect(r.json.problems[0]).toMatchObject({
      count: 1,
      template: "Node processing failed",
      cause: "java.net.ConnectException: refused",
    });
    expect(r.json.problems[1].count).toBe(9);
    expect(r.json.more_problems).toBe(2);
  });

  describe("what failed at level INFO (ADR 0034)", () => {
    const id = `${U}-request-5/0`;
    const REC = "managed/alpha_thing/44444444-2222-4333-8444-555555555555";
    const at = { transactionId: id };
    const run = (list: FakeEvent[], ...more: string[]) =>
      h.plog(["trace", "dev", id, "--since", "1h", "-o", "q", ...more], {
        tenant: fakeTenant({ events: byTime(list) }),
      });

    it("shows record changes and syncs, and lists the failed ones as problems", async () => {
      const r = await run([
        request(ago(20, 3), "POST", "/openidm/managed/alpha_thing", "201", { txid: id }),
        recordChange(ago(20, 1), "CREATE", REC, { ...at, message: "create" }),
        sync(ago(20, 2), "mapA", at),
        sync(ago(20, 2), "mapB", { ...at, status: "FAILURE", message: "The target said no" }),
      ]);
      const lines = r.json.timeline.map((l: string) => l.slice(13));
      expect(lines).toEqual([
        `idm-activity  CREATE ${REC}`,
        "idm-sync  sync mapA CREATE (ABSENT)",
        "idm-sync  sync mapB CREATE (ABSENT) → FAILURE: The target said no",
        "idm-access  access POST /openidm/managed/alpha_thing → 201 (12 ms)",
      ]);
      expect(r.json.problems).toEqual([
        {
          count: 1,
          source: "idm-sync",
          level: "INFO",
          template: "sync mapB CREATE (ABSENT) → FAILURE: The target said no",
        },
      ]);
      expect(r.json.next.join("\n")).toContain("plog changes dev");
      expect(r.json.next.join("\n")).not.toContain("-c idm-core");
    });

    it("a 500 from IDM is a problem, and next finds the exception, which has no id", async () => {
      const text = (seconds: number, payload: string): FakeEvent => ({
        timestamp: ago(20, seconds),
        type: "text/plain",
        source: "idm-core",
        payload,
      });
      const list = [
        text(-40, "org.example.OtherException: long before"),
        text(3, "SEVERE: loading the user"),
        text(
          3.005,
          'org.example.ScriptThrownException: TypeError: Cannot read "x" from null\n\tat a.B',
        ),
        text(3.006, "FINE: a quiet line"),
        request(ago(20, 3.01), "GET", "/openidm/endpoint/hello", "500", { txid: id }),
        ...[1, 2].map((s) =>
          amMessage(ago(20, s), "script warning", { level: "WARNING", txid: id }),
        ),
      ];
      const r = await run(list);
      expect(r.json.problems.map((p: { template: string }) => p.template)).toEqual([
        "access GET /openidm/endpoint/hello → 500",
        "script warning",
      ]);
      expect(r.out).not.toContain("TypeError");
      const [search, patterns] = r.json.next;
      expect(search).toMatch(/^plog search dev -c idm-core --from \S+Z --to \S+Z -q '/);
      expect(patterns).toMatch(/^plog patterns dev -c am-core --level warn /);
      const found = await h.plog([...splitCommandLine(search).slice(1), "-o", "core"], {
        tenant: fakeTenant({ events: byTime(list) }),
      });
      expect(found.code, found.err).toBe(0);
      const lines = file("core/events.jsonl").trim().split("\n");
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain("TypeError");
    });

    it("looks back 10 seconds at most, also for a request that took minutes", async () => {
      const slow = request(ago(20), "GET", "/openidm/endpoint/hello", "500", { txid: id });
      const answer = (elapsedTime: unknown) => {
        const p = slow.payload as { response: Record<string, unknown> };
        return { ...slow, payload: { ...p, response: { ...p.response, elapsedTime } } };
      };
      const from = async (elapsedTime: unknown) =>
        Date.parse(/--from (\S+)/.exec((await run([answer(elapsedTime)])).json.next[0])?.[1] ?? "");
      expect(await from(157_000)).toBe(Date.parse(ago(20, -10)));
      expect(await from(undefined)).toBe(Date.parse(ago(20, -10)));
      expect(await from(2000)).toBe(Date.parse(ago(20, -2)));
    });

    it("a refusal isn't a problem, and a 503 from AM needs no idm-core search", async () => {
      const refused = await run([
        request(ago(20), "PATCH", `/openidm/${REC}`, "403", { txid: id }),
      ]);
      expect(refused.json.problems).toEqual([]);
      expect(refused.json.next).toEqual([]);
      const am = request(ago(20), "POST", "/am/json/authenticate", "503", {
        txid: id,
        source: "am-access",
      });
      const down = await run([am]);
      expect(down.json.problems).toHaveLength(1);
      expect(down.json.next.join("\n")).not.toContain("idm-core");
    });

    it("a timeline without room keeps the failure", async () => {
      const list = Array.from({ length: 30 }, (_, i) =>
        request(
          ago(20, i),
          "GET",
          `/openidm/a/${"abcdef"[i % 6]}${"xyz"[i % 3]}`,
          i === 17 ? "502" : "200",
          {
            txid: id,
          },
        ),
      );
      const r = await run(list, "--top", "3");
      expect(r.json.timeline.join("\n")).toContain("→ 502");
    });
  });

  it("--exact keeps to one id, and a saved file needs no profile or window", async () => {
    const exact = await h.plog(["trace", "dev", `${U}-request-3/0`, "--since", "1h", "--exact"], {
      tenant: fakeTenant({ events }),
    });
    // The request, its am-core line, and the idm-core line that mentions the id.
    expect(exact.json.events).toBe(3);
    h.write("all.jsonl", jsonl(events));
    const saved = await h.plog(["trace", "--in", "all.jsonl", `${U}-request-3/0`]);
    expect(saved.code, saved.err).toBe(0);
    expect(saved.json).toMatchObject({ in: "all.jsonl", events: 5, window: null });
  });

  it("refuses a missing or short id, and offers a wider window when nothing is found", async () => {
    const none = await h.plog(["trace", "dev", "--since", "1h"]);
    expect([none.code, none.err]).toEqual([2, expect.stringContaining("needs a transaction id")]);
    const small = await h.plog(["trace", "dev", "abc", "--since", "1h"]);
    expect([small.code, small.err]).toEqual([2, expect.stringContaining("too short")]);
    const empty = await h.plog(["trace", "dev", "no-such-transaction", "--since", "1h"], {
      tenant: fakeTenant({ events }),
    });
    expect(empty.json).toMatchObject({ events: 0, timeline: [], journeys: [] });
    expect(empty.json.next).toEqual(["plog trace dev no-such-transaction --since 7d"]);
  });
});

describe("plog changes", () => {
  const events = byTime([
    amConfig(ago(50), "authenticationTreesService", "Login", ["nodes"], { txid: "s1" }),
    amConfig(ago(50), "PageNode", "n1", ["pageHeader"], { txid: "s1" }),
    amConfig(ago(48), "ScriptingService", "55555555-2222-4333-8444-555555555555", ["script"]),
    idmConfig(
      ago(45),
      "provisioner.openicf/MyConnector",
      { enabled: true, configurationProperties: { password: "hunter2" } },
      { enabled: false, configurationProperties: { password: "hunter3" } },
    ),
    idmConfig(ago(44), "endpoint/x", { a: 1 }, { a: 1 }),
    request(ago(40), "PUT", "/environment/variables/esv-a", "200", { source: "esv-access" }),
    request(ago(39), "GET", "/environment/variables/esv-a", "200", { source: "esv-access" }),
    request(ago(39), "HEAD", "/keys", "404", { source: "log-access" }),
    request(ago(39), "OPTIONS", "/keys", "200", { source: "log-access" }),
    request(ago(38), "POST", "/environment/startup", "200", { source: "esv-access" }),
    idmReady(ago(34)),
    amBoot(ago(30)),
    ...idmCore(ago(33), "INFO"),
  ]);

  it("lists who changed what, with a plain diff, and the restart", async () => {
    const tenant = fakeTenant({ events });
    const r = await h.plog(["changes", "dev", "--since", "1h", "-o", "c"], { tenant });
    expect(r.code, r.err).toBe(0);
    expect(r.json.changes).toBe(6);
    expect(r.json.by_type).toMatchObject({
      journey: 1,
      script: 1,
      connector: 1,
      "esv-variable": 1,
    });
    expect(r.json.flags).toMatchObject({ no_change: 1, failed: 0 });
    const connector = r.json.items.find((i: { type: string }) => i.type === "connector");
    expect(connector).toMatchObject({ object: "MyConnector", op: "UPDATE" });
    expect(connector.diff).toEqual([
      "~ /enabled: true → false",
      "~ /configurationProperties/password: hunter2 → hunter3",
    ]);
    expect(r.json.items.map((i: { object: string }) => i.object)).not.toContain("x");
    expect(r.json.restarts).toMatchObject([
      { asked: ago(38), idm_ready: "+4m", am_started: "+8m" },
    ]);
    expect(file("c/changes.json")).toContain("hunter2 → hunter3");
    expect(file("c/events.jsonl")).toContain("hunter2");
    expect(tenant.requests.filter((q) => q.url.includes("/monitoring/logs?"))).toHaveLength(2);
  });

  it("--mask hides secrets and people, on stdout and in changes.json", async () => {
    const argv = ["changes", "dev", "--since", "1h", "--mask", "-o", "m"];
    const r = await h.plog(argv, { tenant: fakeTenant({ events }) });
    const connector = r.json.items.find((i: { type: string }) => i.type === "connector");
    expect(connector.diff).toContain("~ /configurationProperties/password: <masked> → <masked>");
    expect(r.out + file("m/changes.json")).not.toMatch(/hunter|@example\.com/);
    expect(file("m/events.jsonl")).toContain("hunter2");
  });

  /** repo.ds replaced by an object without most of its keys, too large for one entry. */
  const replaced = idmConfig(
    ago(20),
    "repo.ds",
    { embedded: false, mapping: {}, security: {}, ldap: {}, queries: { all: "x".repeat(500) } },
    { queries: {} },
  );

  it("joins a change the tenant stored in two entries, and keeps both in the file", async () => {
    const halves = split(replaced);
    const stored = byTime([...events, ...halves]);
    const live = await h.plog(["changes", "dev", "--since", "1h", "-o", "s"], {
      tenant: fakeTenant({ events: stored }),
    });
    const saved = await h.plog(["changes", "--in", "s", "-o", "s2"]);
    for (const r of [live, saved]) {
      expect(r.code, r.err).toBe(0);
      expect(r.json.changes).toBe(7);
      expect(r.json.joined).toBe(1);
      const change = r.json.items.find((i: { object: string }) => i.object === "repo.ds");
      expect(change.flags).toContainEqual(expect.stringMatching(/^full_replace: 4 of 5/));
      expect(JSON.stringify(r.json.warnings)).not.toContain("split_entries");
    }
    // An event counts once, though the file holds both entries, byte for byte.
    const kept = `${file("s/events.jsonl")}${file("s/idm-ready.jsonl")}`.trim().split("\n");
    expect(live.json.events).toBe(kept.length - 1);
    for (const half of halves) expect(kept).toContain(JSON.stringify(half));
  });

  it("says so when only half of a large event is there", async () => {
    const tenant = fakeTenant({ events: byTime([...events, split(replaced)[0]]) });
    const r = await h.plog(["changes", "dev", "--since", "1h"], { tenant });
    expect(r.json.changes).toBe(6);
    expect(r.json).not.toHaveProperty("joined");
    expect(r.json.warnings).toContainEqual(
      expect.objectContaining({
        code: "split_entries",
        count: 1,
        message: expect.stringMatching(/may be missing from the result/),
      }),
    );
  });

  it("filters a saved file by the fields of the whole event", async () => {
    h.write("big.jsonl", jsonl([...split(replaced), amAccess(ago(10))]));
    const argv = ["stats", "--in", "big.jsonl", "--group", "objectId"];
    const all = await h.plog(argv);
    expect(all.json).toMatchObject({ events: 2, joined: 1, groups: { "repo.ds": 1 } });
    const some = await h.plog([...argv, "-q", '/payload/objectId eq "repo.ds"']);
    expect(some.json).toMatchObject({ events: 1, joined: 1 });
    const none = await h.plog([...argv, "-q", '/payload/objectId eq "other"']);
    expect(none.json.events).toBe(0);
    expect(none.json).not.toHaveProperty("joined");
  });

  it("names the admin behind AM's internal user, by the session", async () => {
    const by = "bbbbbbbb-1111-4222-8333-444444444444";
    const saves = byTime([
      sessionCreated(ago(300), by, "session-2"),
      amConfig(ago(50), "authenticationTreesService", "A", ["nodes"], {
        userId: "dsameuser",
        session: "session-1",
      }),
      amConfig(ago(49), "ScriptingService", "s", ["script"], { session: "session-1" }),
      amConfig(ago(40), "authenticationTreesService", "B", ["nodes"], {
        userId: "dsameuser",
        session: "session-2",
      }),
      amConfig(ago(30), "authenticationTreesService", "C", ["nodes"], {
        userId: "dsameuser",
        session: "session-3",
      }),
    ]);
    const r = await h.plog(["changes", "dev", "--since", "1h", "-o", "w"], {
      tenant: fakeTenant({ events: saves }),
    });
    expect(r.code, r.err).toBe(0);
    const who = Object.fromEntries(
      r.json.items.map((i: { object: string; by: string }) => [i.object, i.by]),
    );
    expect(who).toMatchObject({ A: who.s, B: by, C: "dsameuser" });
    expect(who.A).not.toBe("dsameuser");
    expect(file("w/changes.json")).toContain('"recorded_as": "dsameuser"');
  });

  it("narrows by kind, object and person, and skips idm-core with --no-restarts", async () => {
    const tenant = fakeTenant({ events });
    const r = await h.plog(
      [
        "changes",
        "dev",
        "--since",
        "1h",
        "--type",
        "connector,endpoint",
        "--object",
        "myconn",
        "--no-restarts",
      ],
      { tenant },
    );
    expect(r.json).toMatchObject({ changes: 1, others: 5 });
    expect(r.json.restarts).toBeUndefined();
    expect(tenant.requests.filter((q) => q.url.includes("/monitoring/logs?"))).toHaveLength(1);
    h.write("saved.jsonl", jsonl(events));
    const by = await h.plog(["changes", "--in", "saved.jsonl", "--by", "aaaaaaaa"]);
    expect(by.json.changes).toBe(4);
  });

  it("points pctl's --name at --object", async () => {
    const r = await h.plog(["changes", "dev", "--days", "7", "--type", "connector", "--name", "X"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("plog changes dev --since 7d --type connector --object X");
  });

  it("--resolve without a service account keeps the ids and says why", async () => {
    const r = await h.plog(["changes", "dev", "--since", "1h", "--resolve"], {
      tenant: fakeTenant({ events }),
    });
    expect(r.code, r.err).toBe(0);
    expect(r.json.unresolved).toMatchObject({
      ids: 3,
      why: expect.stringContaining("no service account"),
    });
  });
});
