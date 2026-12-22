import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ago,
  amAccess,
  amMessage,
  type FakeEvent,
  idmCore,
  jsonl,
  moduleLogin,
  request,
  scheduledTask,
  series,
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

  it("masks what it prints, and --no-mask doesn't", async () => {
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
    const masked = await h.plog(argv, { tenant: fakeTenant({ events }) });
    expect(masked.json.groups).toEqual({ "<email>": 2 });
    const plain = await h.plog([...argv, "--no-mask"], { tenant: fakeTenant({ events }) });
    expect(plain.json.groups).toEqual({ "demo@example.com": 2 });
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
