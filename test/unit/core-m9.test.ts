import { describe, expect, it } from "vitest";
import { attribute, type ConfigChange, readChanges, restarts } from "../../src/core/changes";
import {
  type Facts,
  findings,
  mostImportant,
  readLogins,
  type TimelineItem,
  timelineOf,
} from "../../src/core/incident";
import { compileFilter } from "../../src/core/localfilter";
import type { LogEvent } from "../../src/core/logapi";
import { Miner, RecordReader } from "../../src/core/patterns";
import { parseUntil, sourcesOf } from "../../src/core/until";
import { conditionFilter, Watcher, watchFilter } from "../../src/core/watch";
import {
  ago,
  amBoot,
  amConfig,
  amMessage,
  type FakeEvent,
  idmConfig,
  idmReady,
  moduleLogin,
  request,
  treeLogin,
} from "../fixtures/logs";

const at = (minutes: number, seconds = 0) => Date.parse(ago(minutes, seconds));
const ev = (e: FakeEvent) => e as unknown as LogEvent;
const startup = (t: string) =>
  request(t, "POST", "/environment/startup", "200", { source: "environment-access" });

describe("--until", () => {
  it("reads every form, and several joined with or", () => {
    expect(parseUntil("restart ready", "x")).toEqual([{ kind: "restart", text: "restart ready" }]);
    expect(parseUntil("no successful for 10m", "x")).toEqual([
      { kind: "absent", text: "no SUCCESSFUL for 10m", name: "SUCCESSFUL", for: 600_000 },
    ]);
    expect(parseUntil("FAILED > 5/min or errors>=3 or new>0 in 5m", "x")).toMatchObject([
      { kind: "count", name: "FAILED", min: 6, within: 60_000 },
      { kind: "count", name: "errors", min: 3, within: undefined },
      { kind: "count", name: "new", min: 1, within: 300_000 },
    ]);
    expect(parseUntil('text "ready or not" or 5xx>0', "x")).toMatchObject([
      { kind: "text", words: "ready or not" },
      { kind: "count", name: "5xx", min: 1 },
    ]);
  });

  it.each([
    "restart redy",
    "Connection refused",
    "no FAILD for 5m",
    "FAILED>5/fortnight",
    "",
    "or",
  ])("refuses %j instead of waiting for ever", (text) => {
    expect(() => parseUntil(text, "plog watch dev")).toThrow(/isn't a condition|doesn't count/);
  });

  it("knows the sources a condition needs", () => {
    const of = (t: string) => parseUntil(t, "x").flatMap(sourcesOf);
    expect(of("FAILED>0")).toEqual(["am-authentication"]);
    expect(of("restart ready")).toEqual(["am-config", "idm-core"]);
    expect(of("text x")).toEqual([]);
  });
});

describe("the watch filter", () => {
  const passes = compileFilter(watchFilter("error") as string);
  it("lets through what watch reports and nothing else", () => {
    const yes = [
      treeLogin(ago(1), "FAILED"),
      amMessage(ago(1), "broken", { level: "ERROR" }),
      amConfig(ago(1), "ScriptingService", "s", ["script"]),
      idmConfig(ago(1), "endpoint/x", { a: 1 }, { a: 2 }),
      amBoot(ago(1)),
      idmReady(ago(1)),
      startup(ago(1)),
      request(ago(1), "GET", "/openidm/x", "500", { source: "idm-access" }),
    ];
    const no = [
      moduleLogin(ago(1)),
      amMessage(ago(1), "fine", { level: "DEBUG" }),
      request(ago(1), "GET", "/openidm/x", "200", { source: "idm-access" }),
    ];
    expect(yes.map((e) => passes(ev(e)))).toEqual(yes.map(() => true));
    expect(no.map((e) => passes(ev(e)))).toEqual(no.map(() => false));
    expect(watchFilter("all")).toBeUndefined();
  });

  it("adds a text condition's own events, quotes escaped", () => {
    const [c] = parseUntil("text done", "x");
    const f = compileFilter(conditionFilter(c as never) as string);
    expect(f(ev(amMessage(ago(1), "Import DONE", { level: "INFO" })))).toBe(true);
    expect(f(ev(amMessage(ago(1), "started", { level: "INFO" })))).toBe(false);
  });
});

describe("Watcher", () => {
  const watcher = (until?: string, own = false) => {
    const w = new Watcher({
      level: "error",
      own,
      conditions: until ? parseUntil(until, "x") : [],
    });
    w.start = at(60);
    return w;
  };
  const said = (w: Watcher, now: number, end = false) =>
    w.tell(now, end).map((l) => `${l.kind} ${l.text}`);

  it("names a new error pattern once, and not one from the baseline", () => {
    const w = watcher();
    const old = (t: string) => ev(amMessage(t, "Cannot reach host 10.0.0.1", { level: "ERROR" }));
    w.baseline(old(ago(70)));
    w.endBaseline();
    w.push(old(ago(5)), at(5));
    w.push(ev(amMessage(ago(5), "Script x failed", { level: "ERROR", txid: "t-1" })), at(5));
    w.push(ev(amMessage(ago(4), "Script x failed", { level: "ERROR", txid: "t-2" })), at(4));
    const lines = said(w, at(4));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^NEW am-core ERROR .*Script x failed txid t-1$/);
    expect(w.sum(at(4))?.text).toBe("errors am-core 3 | new patterns 1");
    expect(w.sum(at(3))).toBeUndefined();
  });

  it("tells a journey save as one change once it has settled, over two polls", () => {
    const w = watcher();
    const o = { txid: "save-1" };
    w.push(ev(amConfig(ago(5), "authenticationTreesService", "Login", ["nodes"], o)), at(5));
    expect(said(w, at(5))).toEqual([]);
    w.push(ev(amConfig(ago(5), "PageNode", "n1", ["stage"], o)), at(5, 5));
    expect(said(w, at(5, 6))).toEqual([]);
    expect(said(w, at(5, 14))).toEqual([
      expect.stringMatching(
        /^CHANGE journey Login UPDATE \(1 nodes, changed: PageNode\(stage\)\) by /,
      ),
    ]);
    // A save that changed nothing isn't worth a line.
    w.push(ev(amConfig(ago(4), "authenticationTreesService", "Login", [])), at(4));
    expect(said(w, at(3))).toEqual([]);
  });

  it("restart ready: IDM and AM, both after the last request", () => {
    const w = watcher("restart ready");
    w.push(ev(idmReady(ago(50))), at(50));
    w.push(ev(amBoot(ago(49))), at(49));
    w.push(ev(startup(ago(48))), at(48));
    expect(said(w, at(47))).toHaveLength(3);
    expect(w.check(at(47))).toBe(false);
    w.push(ev(idmReady(ago(44))), at(44));
    said(w, at(43));
    expect(w.check(at(43))).toBe(false);
    w.push(ev(amBoot(ago(42))), at(42));
    said(w, at(41));
    expect(w.check(at(41))).toBe(true);
    expect(w.met?.why).toMatch(/^IDM up at .*\(\+4m\), AM up at .*\(\+6m\)$/);
  });

  it("counts a rate over its own span, and absence a minute late", () => {
    const rate = watcher("FAILED>2/1m");
    for (const s of [0, 40, 80, 100]) rate.push(ev(treeLogin(ago(30, s), "FAILED")), at(30, s));
    // 0, 40 and 80 s are 80 s apart; 40, 80 and 100 s are 60 s apart, which isn't within 1 min.
    expect(rate.check(at(28))).toBe(false);
    rate.push(ev(treeLogin(ago(30, 95), "FAILED")), at(28));
    expect(rate.check(at(28))).toBe(true);
    expect(rate.met?.condition).toBe("FAILED>2/1m");

    const absent = watcher("no SUCCESSFUL for 10m");
    absent.push(ev(treeLogin(ago(30), "SUCCESSFUL")), at(30));
    expect(absent.check(at(20, 30))).toBe(false);
    expect(absent.check(at(19))).toBe(true);
    const never = watcher("no SUCCESSFUL for 10m");
    expect(never.check(at(51))).toBe(false);
    expect(never.check(at(49))).toBe(true);
    expect(never.met?.why).toMatch(/^none since/);
  });

  it("says once that logins stopped, and once that they work again", () => {
    const w = watcher();
    const lines: string[] = [];
    for (let m = 60; m > 0; m--) {
      const down = m <= 40 && m > 15;
      w.push(ev(treeLogin(ago(m), down ? "FAILED" : "SUCCESSFUL")), at(m));
      lines.push(...said(w, at(m)));
    }
    expect(lines).toEqual([
      expect.stringMatching(/^LOGINS no SUCCESSFUL for 1\d?m.* while \d+ others came/),
      "LOGINS working again after 26m (25 others came meanwhile)",
    ]);
    expect(w.outages).toEqual([{ from: at(41), to: at(15), failed: 25 }]);
  });

  it("with the user's own filter, mines whatever it lets through", () => {
    const line = request(ago(5), "GET", "/am/x", "401", { source: "am-access" });
    const own = watcher(undefined, true);
    own.push(ev(line), at(5));
    expect(said(own, at(5))[0]).toMatch(/^NEW am-access .*GET \/am\/x → 401/);
    const plain = watcher();
    plain.push(ev(line), at(5));
    expect(said(plain, at(5))).toEqual([]);
  });
});

describe("incident", () => {
  const t = { context: at(240), from: at(120), to: at(0) };
  const build = (events: FakeEvent[]): Facts => {
    const all = events.map(ev).sort((a, b) => a.timestamp?.localeCompare(b.timestamp ?? "") ?? 0);
    const { changes, starts } = readChanges(all);
    attribute(changes, new Map());
    const miner = new Miner();
    const reader = new RecordReader();
    for (const e of all.filter((x) => x.source === "am-core")) {
      const phase = Date.parse(e.timestamp ?? "") < t.from ? "baseline" : "window";
      for (const r of reader.push(e)) miner.add(r, phase);
    }
    return {
      ...t,
      logins: readLogins(
        all.filter((e) => e.source === "am-authentication"),
        t,
      ),
      changes: changes as ConfigChange[],
      restarts: restarts(changes, starts),
      patterns: miner.ranked(),
      failures: { window: new Map(), before: 0 },
      partly: [],
    };
  };
  const logins = (down: (m: number) => boolean) =>
    Array.from({ length: 48 }, (_, i) => 240 - i * 5).map((m) =>
      treeLogin(ago(m), down(m) ? "FAILED" : "SUCCESSFUL"),
    );

  it("puts the outage, the last change before it and the new errors in order, and names no cause", () => {
    const f = build([
      ...logins((m) => m <= 90 && m > 30),
      amMessage(ago(200), "old trouble", { level: "ERROR" }),
      amMessage(ago(100), "old trouble", { level: "ERROR" }),
      amMessage(ago(89), "NullPointerException in Widget", { level: "ERROR" }),
      idmConfig(ago(92), "endpoint/x", { a: 1 }, { a: 2 }),
      startup(ago(38)),
      idmReady(ago(34)),
    ]);
    const said = findings(f, () => "plog x").map((x) => x.finding);
    expect(said[0]).toMatch(
      /^No successful login after .* until .* \(1h5m\): 12 failed, 12 of them Login/,
    );
    expect(said[1]).toMatch(
      /^The last change before the first failure was 2m earlier, at .*: endpoint x UPDATE/,
    );
    expect(said[2]).toMatch(
      /^1 error pattern first seen around then: am-core .*NullPointerException/,
    );
    expect(said[3]).toMatch(
      /^The last change before logins worked again was 8m earlier.*restart of AM and IDM/,
    );
    expect(said.join(" ")).not.toMatch(/caused|because|due to/i);
    expect(timelineOf(f).map((i) => i.text.replace(/[:,].*/, ""))).toEqual([
      "last successful login",
      "change",
      "first failed login after it",
      "new error",
      expect.stringMatching(/^restart asked for by /),
      "an IDM instance is up",
      "logins work again",
    ]);
  });

  it("tells instances that start one after another in one line", () => {
    const f = build([
      startup(ago(60)),
      ...[55, 52, 41, 20].map((m) => idmReady(ago(m))),
      amBoot(ago(50)),
    ]);
    const ups = timelineOf(f).filter((i) => i.kind === "up");
    expect(ups.map((i) => i.text)).toEqual([
      expect.stringMatching(/^3 IDM instances are up, the last one at /),
      "an AM instance is up",
      "an IDM instance is up",
    ]);
  });

  it("fills the timeline by weight: logins, restarts, changes, then exceptions and frequent errors", () => {
    const item = (
      m: number,
      kind: TimelineItem["kind"],
      text: string,
      more = {},
    ): TimelineItem => ({
      at: at(m),
      kind,
      text,
      ...more,
    });
    const items = [
      item(100, "login", "last successful login"),
      item(90, "login", "first failed login after it"),
      item(95, "restart", "restart asked for by x"),
      ...Array.from({ length: 20 }, (_, i) => item(200 - i * 5, "change", `change ${i}`)),
      ...Array.from({ length: 50 }, (_, i) => item(80 - i, "error", `rare ${i}`, { count: 1 })),
      item(10, "error", "frequent", { count: 99 }),
      item(20, "error", "thrown", { count: 1, cause: true }),
    ];
    const few = mostImportant(items, 12);
    const texts = few.items.map((i) => i.text);
    expect(texts).toHaveLength(12);
    expect(few.items.map((i) => i.at)).toEqual(few.items.map((i) => i.at).sort((a, b) => a - b));
    for (const t of ["last successful login", "restart asked for by x", "thrown", "frequent"]) {
      expect(texts).toContain(t);
    }
    // Of the changes the 5 nearest to the first failure, which was 90 minutes ago (105 to 125).
    expect(texts.filter((x) => x.startsWith("change"))).toEqual([
      "change 15",
      "change 16",
      "change 17",
      "change 18",
      "change 19",
    ]);
    expect(few.leftOut).toEqual({ errors: 48, others: 15 });
    expect(mostImportant(items, 200).leftOut).toEqual({ errors: 0, others: 0 });
  });

  it("says so when nothing stands out, and when an outage has no known start or end", () => {
    const calm = findings(build(logins(() => false)), () => undefined);
    expect(calm.map((x) => x.finding)).toEqual([
      "No stretch without a successful login: 24 of 24 journeys succeeded.",
      "No error messages from AM or IDM in the window.",
    ]);
    const [all] = findings(build(logins(() => true)), () => undefined);
    expect(all?.finding).toMatch(/^No successful login since before .* to the end of the window/);
    expect(findings(build([]), () => undefined)[0]?.finding).toMatch(/^No journey was completed/);
  });
});
