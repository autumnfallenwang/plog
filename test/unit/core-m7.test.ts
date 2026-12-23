import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeEvent, fieldText, inSources, levelOf } from "../../src/core/events";
import { compileFilter } from "../../src/core/localfilter";
import type { LogEvent } from "../../src/core/logapi";
import {
  loggerMatcher,
  Miner,
  normalise,
  RecordReader,
  rootCause,
  templateOf,
  tokens,
} from "../../src/core/patterns";
import { savedEvents, savedFiles } from "../../src/core/saved";
import {
  bucketAnomalies,
  Counter,
  chooseBucket,
  durationText,
  goodGaps,
} from "../../src/core/stats";
import {
  ago,
  amAccess,
  amCore,
  amMessage,
  envAccess,
  type FakeEvent,
  compileFilter as fakeCompile,
  fragment,
  idmCore,
  jsonl,
  nodeLogin,
  recordChange,
  request,
  scheduledTask,
  sync,
  treeLogin,
} from "../fixtures/logs";

const T = ago(60);
const ev = (e: unknown) => e as LogEvent;
const lines = (level: string, message: string) => idmCore(T, level, message).map(ev);

describe("fields and descriptions of events", () => {
  it("reads a level whatever the source calls it", () => {
    expect(levelOf(ev(amCore(T, "ERROR")))).toBe("ERROR");
    expect(levelOf(ev(envAccess(T, "info")))).toBe("INFO");
    expect(lines("SEVERE", "x").map(levelOf)).toEqual([undefined, "SEVERE"]);
  });

  it("searches arrays without an index, as the tenant's filters do", () => {
    const e = ev(treeLogin(T, "FAILED", "Reset"));
    expect(fieldText(e, "entries/info/treeName")).toBe("Reset");
    expect(fieldText(e, "/payload/result")).toBe("FAILED");
    expect(fieldText(e, "source")).toBe("am-authentication");
    expect(fieldText(e, "no/such/field")).toBeUndefined();
  });

  it("matches the family sources and environment-access's own sub-sources", () => {
    expect(inSources(ev(amCore(T, "INFO")), ["am-everything"])).toBe(true);
    expect(inSources(ev(amCore(T, "INFO")), ["idm-everything", "am-access"])).toBe(false);
    expect(inSources(ev(envAccess(T)), ["environment-access"])).toBe(true);
  });

  it("describes audit events, which have no message, by their facts", () => {
    expect(describeEvent(ev(treeLogin(T, "FAILED")))).toBe(
      "AM-TREE-LOGIN-COMPLETED Login → FAILED",
    );
    expect(describeEvent(ev(nodeLogin(T, "Get Session", "false")))).toBe(
      "AM-NODE-LOGIN-COMPLETED Login Get Session → false",
    );
    expect(
      describeEvent(ev(request(T, "GET", "https://t.example/openidm/managed/x?_f=1", "404"))),
    ).toBe("access GET /openidm/managed/x → 404");
    expect(describeEvent(ev(scheduledTask(T, "FAILED")))).toBe("scheduled task scanner → FAILED");
    expect(
      describeEvent(ev(amMessage(T, "Oh no", { exception: "java.io.IOException: gone\n\tat x" }))),
    ).toBe("Oh no ← java.io.IOException: gone");
  });
});

describe("the tenant's filters, evaluated on a file", () => {
  const events = [
    amCore(T, "ERROR"),
    amCore(T, "INFO"),
    amAccess(T, "tx-9"),
    ...idmCore(T, "SEVERE", "it broke"),
    envAccess(T, "error"),
    fragment(T),
    treeLogin(T, "FAILED", "Reset"),
    request(T, "GET", "/openidm/info/ping", "200"),
    request(T, "POST", "/openidm/managed/x", "404"),
  ];

  it.each([
    '/payload/level eq "error"',
    '/payload/level sw "err"',
    '/payload co "SEVERE"',
    '/payload co "ERROR"',
    '/payload sw "severe"',
    '(/payload/level eq "ERROR" or /payload/severity eq "ERROR")',
    '!(/payload/level eq "INFO")',
    '/payload/transactionId co "tx-9" and /payload/realm pr',
    '/payload/entries/info/treeName eq "reset"',
    '/payload/http/request/path co "openidm" and !(/payload/response/statusCode eq "200")',
    "true",
  ])("%s keeps what the fake tenant keeps", (filter) => {
    const ours = compileFilter(filter);
    const theirs = fakeCompile(filter);
    expect(events.map((e) => ours(ev(e)))).toEqual(events.map((e) => theirs(e)));
  });

  it("compares numbers as numbers and text as text", () => {
    const e = ev(amAccess(T));
    expect(compileFilter("/payload/response/elapsedTime gt 9")(e)).toBe(true);
    expect(compileFilter("/payload/response/elapsedTime lt 9")(e)).toBe(false);
    expect(compileFilter('/timestamp ge "2026-01-01"')(e)).toBe(true);
  });

  it.each([
    ['/payload/level eq "x', /quote isn't closed/],
    ['/payload/level is "x"', /isn't an operator/],
    ['(/payload/level eq "x"', /\) is missing/],
    ["/payload/level eq", /needs a value/],
    ['/a eq "x" /b eq "y"', /unexpected/],
  ])("refuses %s, saying why", (filter, why) => {
    expect(() => compileFilter(filter)).toThrow(why);
  });
});

describe("saved files", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "plog-saved-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reads every event, counts lines that aren't events, and skips a line being written", () => {
    const file = join(dir, "a.jsonl");
    const good = [amCore(T, "INFO"), amCore(T, "ERROR")];
    writeFileSync(file, `${jsonl(good)}not json\n{"no":"payload"}\n\n{"timestamp":"half`);
    const stats = { bad: 0 };
    const read = [...savedEvents([file], stats)];
    expect(read.map((r) => r.event)).toEqual(good);
    expect(stats.bad).toBe(2);
  });

  it("keeps lines whole across read chunks, multi-byte characters included", () => {
    const file = join(dir, "big.jsonl");
    const events = Array.from({ length: 300 }, (_, i) => amMessage(T, `${i} ${"é".repeat(5000)}`));
    writeFileSync(file, jsonl(events));
    const stats = { bad: 0 };
    expect([...savedEvents([file], stats)].map((r) => r.event)).toEqual(events);
    expect(stats.bad).toBe(0);
  });

  it("takes a folder's .jsonl files in name order, without noise.jsonl", () => {
    for (const f of ["b.jsonl", "a.jsonl", "noise.jsonl", "stats.json"])
      writeFileSync(join(dir, f), "");
    expect(savedFiles(dir, dir, "x").map((f) => f.slice(dir.length + 1))).toEqual([
      "a.jsonl",
      "b.jsonl",
    ]);
    expect(() => savedFiles(join(dir, "nope"), "nope", "x")).toThrow(/no such file/);
  });
});

describe("audit events in words (ADR 0034)", () => {
  const REC = "managed/alpha_thing/44444444-2222-4333-8444-555555555555";
  const say = (e: FakeEvent) => describeEvent(e as unknown as LogEvent);

  it.each([
    ["an empty message", recordChange(ago(1), "PATCH", REC), `PATCH ${REC}`],
    [
      "a message that only repeats the operation",
      recordChange(ago(1), "CREATE", REC, { message: "create" }),
      `CREATE ${REC}`,
    ],
    [
      "the fields that changed",
      recordChange(ago(1), "UPDATE", REC, { changedFields: ["mail", "sn"] }),
      `UPDATE ${REC} [mail,sn]`,
    ],
    [
      "a failure, its message and exception",
      recordChange(ago(1), "PATCH", REC, {
        status: "FAILURE",
        message: "Policy validation failed",
        exception: "org.example.ForbiddenException: no\n\tat x",
      }),
      `PATCH ${REC} → FAILURE: Policy validation failed ← org.example.ForbiddenException: no`,
    ],
    [
      "a sync",
      sync(ago(1), "managedThing_systemTarget"),
      "sync managedThing_systemTarget CREATE (ABSENT)",
    ],
    [
      "a sync that failed before it had an action",
      sync(ago(1), "managedThing_systemTarget", {
        action: null,
        situation: null,
        status: "FAILURE",
        message: "The target said no",
      }),
      "sync managedThing_systemTarget → FAILURE: The target said no",
    ],
    [
      "a reconciliation, with its message",
      {
        ...sync(ago(1), "m1", {
          eventName: "recon",
          action: null,
          situation: null,
          message: "Started by x",
        }),
        source: "idm-recon",
      },
      "recon m1: Started by x",
    ],
    // Not an audit event: a script's log line may have any of these words as a field.
    [
      "a log message",
      {
        ...recordChange(ago(1), "PATCH", REC),
        payload: { logger: "a.B", operation: "PATCH", message: "hello" },
      },
      "hello",
    ],
    [
      "an exception without a message",
      amMessage(ago(1), "", { exception: "java.io.IOException: disk full" }),
      "java.io.IOException: disk full",
    ],
  ])("%s", (_, event, text) => expect(say(event as FakeEvent)).toBe(text));

  it("counts them by what was done, and never merges two mappings or operations", () => {
    const id = (i: number) => `managed/alpha_thing/person-${"abcdefgh"[i]}`;
    const miner = new Miner();
    const reader = new RecordReader();
    const events = [
      ...[0, 1, 2].map((i) =>
        recordChange(ago(9 - i), "PATCH", id(i), { changedFields: [`f${i}`] }),
      ),
      ...[3, 4].map((i) => recordChange(ago(9 - i), "UPDATE", id(i))),
      recordChange(ago(3), "PATCH", "managed/alpha_other/x"),
      recordChange(ago(3), "PATCH", id(5), { status: "FAILURE" }),
      ...["mapA", "mapB"].flatMap((m) => [
        sync(ago(2), m),
        sync(ago(2), m, { action: "UPDATE", situation: "CONFIRMED" }),
        sync(ago(2), m, { status: "FAILURE", message: "target 1 said no" }),
        sync(ago(1), m, { status: "FAILURE", message: "target 2 said no" }),
      ]),
    ];
    for (const e of events) {
      for (const r of reader.push(e as unknown as LogEvent)) miner.add(r);
    }
    expect(Object.fromEntries(miner.ranked().map((p) => [templateOf(p), p.count]))).toEqual({
      "PATCH managed/alpha_thing/<id>": 3,
      "UPDATE managed/alpha_thing/<id>": 2,
      "PATCH managed/alpha_other/<id>": 1,
      "PATCH managed/alpha_thing/<id> → FAILURE": 1,
      "sync mapA CREATE (ABSENT)": 1,
      "sync mapA UPDATE (CONFIRMED)": 1,
      "sync mapA CREATE (ABSENT) → FAILURE: target <n> said no": 2,
      "sync mapB CREATE (ABSENT)": 1,
      "sync mapB UPDATE (CONFIRMED)": 1,
      "sync mapB CREATE (ABSENT) → FAILURE: target <n> said no": 2,
    });
  });
});

describe("patterns", () => {
  it("masks what varies and keeps what identifies the message", () => {
    expect(
      normalise(
        "User 11111111-2222-4333-8444-555555555555 from 192.0.2.7:443 failed 3 times in 12.5ms, see https://t.example/a/b?c=d",
      ),
    ).toBe("User <id> from <ip> failed <n> times in <n>ms, see <host>/a/b?<query>");
    expect(normalise("OAuth2 v1 S3cret /oauth2/realms")).toBe("OAuth2 v1 S3cret /oauth2/realms");
    expect(normalise("mail demo@example.com at 2026-12-16T11:05:00.123Z")).toBe(
      "mail <email> at <time>",
    );
    expect(normalise("access GET /openidm/managed/x → 404")).toMatch(/→ 404$/);
  });

  it("reduces JSON in a message to its keys", () => {
    expect(normalise('headers :: {"host":["a b"],"x-id":["1"]} done')).toBe(
      "headers :: <json:host,x-id> done",
    );
    expect(normalise('got [{"a":{"b":"}"}},{"a":1}]')).toBe("got <json:a>");
    expect(normalise('cut {"name":"x","other":"yy')).toBe("cut <json:name,other>");
    expect(normalise("a {placeholder} and [1, 2]")).toBe("a {placeholder} and [<n>, <n>]");
  });

  it("keeps a quoted phrase or a list as one word", () => {
    expect(tokens("Script 'My long name' got [a, b, c] and can't go")).toEqual([
      "Script",
      "'My long name'",
      "got",
      "[a, b, c]",
      "and",
      "can't",
      "go",
    ]);
  });

  const mine = (messages: string[]) => {
    const m = new Miner();
    for (const text of messages)
      m.add({ source: "am-core", level: "ERROR", logger: "L", text, time: T });
    return m.ranked().map((p) => [p.count, templateOf(p)]);
  };

  it("merges messages that differ in a word, and replaces it", () => {
    expect(
      mine(["Could not find journey Login in realm", "Could not find journey Reset in realm"]),
    ).toEqual([[2, "Could not find journey <*> in realm"]]);
  });

  it("never merges two exceptions, or short messages that only share half", () => {
    expect(
      mine([
        "Script failed with java.net.ConnectException: Connection refused",
        "Script failed with java.lang.NullPointerException: Connection refused",
      ]),
    ).toHaveLength(2);
    expect(mine(["Connection refused", "Connection reset"])).toHaveLength(2);
  });

  it("reads idm-core's header, level and cause lines as one message", () => {
    const cause = {
      ...lines("SEVERE", "x")[1],
      payload:
        "Caused by: java.lang.RuntimeException: outer\n\tat a.b(C.java:1)\nCaused by: java.net.ConnectException: refused\n\tat d",
    } as LogEvent;
    const reader = new RecordReader();
    const got = [...lines("SEVERE", "it broke"), cause, ...lines("INFO", "fine")].flatMap((e) =>
      reader.push(e),
    );
    got.push(...reader.flush());
    expect(got).toMatchObject([
      {
        logger: "org.example.idm.Script",
        level: "SEVERE",
        text: "it broke",
        cause: "java.net.ConnectException: refused",
      },
      { logger: "org.example.idm.Script", level: "INFO", text: "fine" },
    ]);
  });

  it("still reads level lines alone, as --level returns them", () => {
    const only = lines("SEVERE", "it broke")[1] as LogEvent;
    const reader = new RecordReader();
    expect([only, only].flatMap((e) => reader.push(e)).concat(reader.flush())).toHaveLength(2);
  });

  it("finds the root cause, and matches loggers with *", () => {
    expect(rootCause("a.B: top\n\tat x\nCaused by: c.D: deep\n\tat y")).toBe("c.D: deep");
    const m = loggerMatcher("scripts.*, org.example.Widget");
    expect([
      m("scripts.AUTH.1"),
      m("org.example.Widget"),
      m("org.example.WidgetX"),
      m(undefined),
    ]).toEqual([true, true, false, false]);
  });
});

describe("stats", () => {
  const H = 3_600_000;
  const at = Date.parse("2026-12-16T00:00:00Z");

  it("picks a bucket that gives at most 48", () => {
    expect(durationText(chooseBucket(24 * H))).toBe("30m");
    expect(durationText(chooseBucket(3 * 24 * H))).toBe("3h");
    expect(durationText(chooseBucket(30 * 24 * H))).toBe("1d");
    expect([90_000, 10_020_000, 45_000].map(durationText)).toEqual(["1m30s", "2h47m", "45s"]);
  });

  it("counts into aligned buckets, keeps empty ones, and marks partial ones", () => {
    const c = new Counter(60_000);
    c.add(at + 5 * 60_000, "a");
    c.add(at + 2.5 * H, "a");
    c.add(Number.NaN, "a");
    const b = c.buckets(H, at + 60_000, at + 3 * H);
    expect(b.map((x) => [x.total, x.partial])).toEqual([
      [1, true],
      [0, false],
      [1, false],
    ]);
    expect(c.undated).toBe(1);
    expect(c.totals.get("a")).toBe(3);
  });

  const bucketsOf = (counts: number[]) =>
    counts.map((n, i) => ({
      at: at + i * H,
      partial: false,
      counts: new Map([["x", n]]),
      total: n,
    }));

  it("reports a spike and a silence, and says what is usual", () => {
    const found = bucketAnomalies(bucketsOf([8, 9, 7, 60, 8, 0, 0, 9]), ["x"], H);
    expect(found.map((a) => [a.kind, a.message])).toEqual([
      ["spike", "x: 60 in 1h, usually 8"],
      ["silence", "no events for 2h, usually 8 in 1h"],
    ]);
    expect(bucketAnomalies(bucketsOf([8, 9, 7, 9, 8, 10]), ["x"], H)).toEqual([]);
    expect(bucketAnomalies(bucketsOf([1, 90]), ["x"], H)).toEqual([]);
  });

  it("doesn't call ordinary bursts spikes, or a few failures an outage where many logins fail", () => {
    const bursts = [0, 54, 0, 0, 22, 0, 77, 0, 34, 0, 0, 15, 54, 0];
    expect(bucketAnomalies(bucketsOf(bursts), ["x"], H).filter((a) => a.kind === "spike")).toEqual(
      [],
    );
    const min = 60_000;
    // Two in three fail, all day long: runs of 4 are ordinary there.
    const all = Array.from({ length: 60 }, (_, i) => ({ t: at + i * 5 * min, ok: i % 5 === 0 }));
    const times = (ok: boolean) => all.filter((x) => x.ok === ok).map((x) => x.t);
    expect(goodGaps(times(true), times(false), "SUCCESSFUL", at, at + 300 * min)).toEqual([]);
    expect(goodGaps([], times(false), "SUCCESSFUL", at, at + 300 * min)).toHaveLength(1);
  });

  it("finds a stretch with failures and no success, also one still going on", () => {
    const min = 60_000;
    const good = [0, 1, 2, 3, 4, 5, 6, 60, 61, 62].map((m) => at + m * min);
    const bad = [20, 25, 30, 40, 50, 70, 75, 80, 85, 90].map((m) => at + m * min);
    const gaps = goodGaps(good, bad, "SUCCESSFUL", at, at + 100 * min);
    expect(gaps.map((g) => g.message)).toEqual([
      "no SUCCESSFUL for 54m while 5 others came",
      "no SUCCESSFUL for 38m while 5 others came, still so at the end of the window",
    ]);
    expect(goodGaps(good, [], "SUCCESSFUL", at, at + 100 * min)).toEqual([]);
  });
});
