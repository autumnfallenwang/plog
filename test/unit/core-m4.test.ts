import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { UsageError } from "../../src/core/exit";
import {
  checkQuery,
  combine,
  firstValue,
  LEVEL_WORDS,
  levelFilter,
  usesFieldPath,
} from "../../src/core/filters";
import { maskEvent, maskText, maskValue } from "../../src/core/mask";
import { BUILT_IN_NOISE, isNoise, loadNoise } from "../../src/core/noise";
import { normalise } from "../../src/core/patterns";
import { rawArrayElements } from "../../src/core/rawjson";
import {
  clampToRetention,
  parseDuration,
  parseTime,
  resolveWindow,
  splitWindow,
  utc,
} from "../../src/core/time";

const NOW = new Date("2026-12-21T18:00:00Z");
const fail = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e as UsageError;
  }
  throw new Error("expected an error");
};

describe("time", () => {
  it("reads durations with a unit", () => {
    expect(parseDuration("30m", "--since", "x <dur>")).toBe(30 * 60_000);
    expect(parseDuration("3d", "--since", "x <dur>")).toBe(3 * 86_400_000);
    const e = fail(() =>
      parseDuration("30", "--since", "plog search dev -c am-core --since <dur>"),
    );
    expect(e.message).toBe("--since 30: needs a unit.");
    expect(e.tries).toEqual(["plog search dev -c am-core --since 30m"]);
  });

  it("needs a zone, and converts offsets to UTC", () => {
    expect(utc(parseTime("2026-12-16T06:05:00-05:00", "--from", (v) => v))).toBe(
      "2026-12-16T11:05:00Z",
    );
    expect(utc(parseTime("2026-12-16T11:05:00.250Z", "--from", (v) => v))).toBe(
      "2026-12-16T11:05:00.250Z",
    );
    expect(utc(parseTime("2026-12-16T06:05:00-0500", "--from", (v) => v))).toBe(
      "2026-12-16T11:05:00Z",
    );
    const e = fail(() => parseTime("2026-12-16T11:05:00", "--from", (v) => `--from ${v}`));
    expect(e.message).toMatch(/has no zone/);
    expect(e.tries[0]).toBe("--from 2026-12-16T11:05:00Z");
  });

  it("refuses dates that don't exist", () => {
    expect(fail(() => parseTime("2026-02-29T00:00:00Z", "--from", (v) => v)).message).toMatch(
      /isn't a real time/,
    );
    expect(fail(() => parseTime("2026-12-16T24:00:00Z", "--from", (v) => v)).message).toMatch(
      /isn't a real time/,
    );
  });

  it("resolves exactly one window form", () => {
    expect(resolveWindow({ since: "1h" }, NOW, "b")).toEqual({
      from: new Date("2026-12-21T17:00:00Z"),
      to: NOW,
    });
    expect(fail(() => resolveWindow({}, NOW, "b")).message).toBe("search needs a time window.");
    expect(fail(() => resolveWindow({ from: "2026-12-21T10:00:00Z" }, NOW, "b")).message).toMatch(
      /--from needs --to/,
    );
    expect(fail(() => resolveWindow({ since: "31d" }, NOW, "b")).message).toMatch(/30 days/);
    // A minute of clock skew is allowed.
    expect(
      resolveWindow({ from: "2026-12-21T17:00:00Z", to: "2026-12-21T18:01:00Z" }, NOW, "b").to,
    ).toEqual(new Date("2026-12-21T18:01:00Z"));
  });

  describe("suggests only windows that run", () => {
    const tries = (from?: string, to?: string, since?: string) =>
      fail(() => resolveWindow({ from, to, since }, NOW, "b")).tries;

    it("corrects both ends at once", () => {
      expect(tries("2026-12-21T10:00:00", "2026-12-21T11:00:00")[0]).toBe(
        "b --from 2026-12-21T10:00:00Z --to 2026-12-21T11:00:00Z",
      );
      expect(tries("2026-12-20", "2026-12-20")).toEqual([
        "b --from 2026-12-20T00:00:00Z --to 2026-12-21T00:00:00Z",
      ]);
      expect(tries("2026-12-21T11:00:00Z", "2026-12-21T10:00:00Z")).toEqual([
        "b --from 2026-12-21T10:00:00Z --to 2026-12-21T11:00:00Z",
      ]);
    });

    const times = [
      undefined,
      "2026-12-21",
      "2026-12-21T17:30:00",
      "2026-12-21T17:30:00Z",
      "2026-12-21T10:00:00-05:00",
      "2026-12-21T23:00:00",
      "2026-12-22T01:00:00Z",
      "2026-13-41T00:00:00Z",
      "yesterday",
    ];
    it.each(times.flatMap((from) => times.map((to) => [from, to] as const)))(
      "--from %s --to %s",
      (from, to) => {
        for (const since of [undefined, "1h"]) {
          let error: UsageError | undefined;
          try {
            resolveWindow({ from, to, since }, NOW, "b");
          } catch (e) {
            error = e as UsageError;
          }
          for (const line of error?.tries ?? []) {
            const [, ...words] = line.split(" ");
            const value = (flag: string) => words[words.indexOf(flag) + 1];
            const window = words.includes("--since")
              ? { since: value("--since") }
              : { from: value("--from"), to: value("--to") };
            expect(() => resolveWindow(window, NOW, "b"), line).not.toThrow();
          }
        }
      },
    );
  });

  it("clamps to 30-day retention and splits into 24-hour parts", () => {
    const w = { from: new Date("2026-11-20T00:00:00Z"), to: new Date("2026-11-23T12:00:00Z") };
    const { kept, skipped } = clampToRetention(w, NOW);
    expect(kept?.from).toEqual(new Date("2026-11-21T18:00:00Z"));
    expect(skipped?.to).toEqual(new Date("2026-11-21T18:00:00Z"));
    expect(splitWindow(kept as typeof w).map((p) => [utc(p.from), utc(p.to)])).toEqual([
      ["2026-11-21T18:00:00Z", "2026-11-22T18:00:00Z"],
      ["2026-11-22T18:00:00Z", "2026-11-23T12:00:00Z"],
    ]);
    expect(
      clampToRetention(
        { from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-10-02T00:00:00Z") },
        NOW,
      ).kept,
    ).toBeUndefined();
  });
});

describe("filters", () => {
  it("uses pctl's level words, each level with the more severe ones", () => {
    expect(LEVEL_WORDS.error).toEqual(["SEVERE", "ERROR", "FATAL"]);
    expect(LEVEL_WORDS.warn).toEqual(["SEVERE", "ERROR", "FATAL", "WARNING", "WARN", "CONFIG"]);
    expect(LEVEL_WORDS.debug).toContain("FINEST");
    expect(levelFilter("all")).toBeUndefined();
    expect(levelFilter("error")).toBe(
      ["SEVERE", "ERROR", "FATAL"]
        .flatMap((w) => [
          `/payload/level eq "${w}"`,
          `/payload/severity eq "${w}"`,
          `/payload sw "${w}:"`,
        ])
        .join(" or "),
    );
  });

  it("combines -q and --level so both must hold", () => {
    expect(combine('/a eq "1"', '/b eq "2"')).toBe('(/a eq "1") and (/b eq "2")');
    expect(combine(undefined, "x")).toBe("x");
  });

  it("finds paths without a leading /, outside quotes, and fixes them", () => {
    expect(() => checkQuery('/payload co "x eq y" and true', (f) => f)).not.toThrow();
    const e = fail(() =>
      checkQuery('(payload/level eq "ERROR") or /payload co "message eq"', (f) => f),
    );
    expect(e.tries).toEqual(['(/payload/level eq "ERROR") or /payload co "message eq"']);
    const pr = fail(() => checkQuery("payload/userId pr", (f) => f));
    expect(pr.tries).toEqual(["/payload/userId pr"]);
  });

  it("tells field filters from text matches", () => {
    expect(usesFieldPath('/payload/level eq "ERROR"')).toBe(true);
    expect(usesFieldPath('/payload co "/payload/level"')).toBe(false);
    expect(firstValue('/payload/objectId eq "repo.ds"')).toBe("repo.ds");
  });
});

describe("noise", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const home = () => {
    const dir = mkdtempSync(join(tmpdir(), "plog-noise-"));
    dirs.push(dir);
    return { dir, file: join(dir, "connections.json"), choice: { dir, from: "default" as const } };
  };

  it("holds pctl's and frodo's 97 loggers plus 6 observed, and is off unless asked", () => {
    expect(BUILT_IN_NOISE).toHaveLength(103);
    expect(new Set(BUILT_IN_NOISE).size).toBe(103);
    expect(loadNoise(home(), false).loggers.size).toBe(0);
    expect(loadNoise(home(), true).loggers.size).toBe(103);
  });

  it("matches a JSON payload's logger exactly; text is never noise", () => {
    const noise = loadNoise(home(), true);
    const logger = BUILT_IN_NOISE[5] as string;
    expect(isNoise({ payload: { logger } }, noise)).toBe(true);
    expect(isNoise({ payload: { logger: `${logger}X` } }, noise)).toBe(false);
    expect(isNoise({ type: "text/plain", payload: `${logger}: hello` }, noise)).toBe(false);
  });

  it("applies noise.json's add and remove", () => {
    const h = home();
    writeFileSync(
      join(h.dir, "noise.json"),
      JSON.stringify({ version: 1, add: ["a.B"], remove: [BUILT_IN_NOISE[0]] }),
    );
    const noise = loadNoise(h, true);
    expect(noise.loggers.has("a.B")).toBe(true);
    expect(noise.loggers.has(BUILT_IN_NOISE[0] as string)).toBe(false);
    expect(noise.loggers.size).toBe(103);
  });
});

describe("mask (tail --echo)", () => {
  it("masks JWTs, credentials, sensitive fields and emails, and nothing else", () => {
    // Put together at run time, so the repo's no-secrets scan doesn't see a JWT in this file.
    const jwt = ["eyJhbGciOiJSUzI1NiJ9", "eyJzdWIiOiJ4In0", "c2ln"].join(".");
    const out = maskEvent({
      timestamp: "2026-12-21T17:00:00Z",
      payload: {
        message: `token ${jwt} for pat@example.com`,
        http: {
          request: {
            headers: { Authorization: ["Basic dXNlcjpwYXNzd29yZA=="], "user-agent": ["curl"] },
          },
        },
        password: "hunter2",
        trackingIds: ["abc"],
      },
    });
    expect(JSON.parse(out)).toEqual({
      timestamp: "2026-12-21T17:00:00Z",
      payload: {
        message: "token <jwt> for <email>",
        http: { request: { headers: { Authorization: ["<masked>"], "user-agent": ["curl"] } } },
        password: "<masked>",
        trackingIds: ["abc"],
      },
    });
  });

  it.each([
    ["Cookies: a1=one two=2", "Cookies: a1=<masked> two=<masked>"],
    [
      "got sid=AbC.123*; lb=01; Path=/ from x",
      "got sid=<masked>; lb=<masked>; Path=<masked> from x",
    ],
    ["amlbcookie=01, then more", "amlbcookie=<masked>, then more"],
    [
      '{"headers":{"cookie":"x"},"password":"p w","n":1}',
      '{"headers":{"cookie":"<masked>"},"password":"<masked>","n":1}',
    ],
    ['body {\\"client_secret\\":\\"s3\\"}', 'body {\\"client_secret\\":\\"<masked>\\"}'],
    [
      "grant_type=x&client_secret=s3&password=p",
      "grant_type=x&client_secret=<masked>&password=<masked>",
    ],
    // Nothing secret: a status, one pair, a filter, a list of words.
    ["statusCode=500 for user=7", "statusCode=500 for user=7"],
    ["uid eq 7; retry later", "uid eq 7; retry later"],
  ])("masks cookies and secrets inside a text: %s", (text, masked) => {
    expect(maskText(text)).toBe(masked);
  });

  /** A made-up value that starts with a number. */
  const value = "1734251234567QWxyz";
  it.each([
    `Cookies: route=${value}; lb=01`,
    `rejected sid=${value}; lb=2026-12-21T17:00:00Z.QWxyz`,
    `sent 'Authorization: Bearer ${value}' twice`,
    `login with password=${value}&user=x`,
    `body {"password":"${value}"}`,
  ])("leaves no part of a value in a pattern, where numbers are <n> already: %s", (text) => {
    expect(maskText(normalise(text))).not.toContain("QWxyz");
    expect(maskText(text)).not.toContain("QWxyz");
  });

  it("keeps what holds no secret in a secret-looking field, and is fast on long texts", () => {
    expect(
      maskValue({ clientSecret: "&{esv.name}", password: "", usePassword: true, sharedSecret: 5 }),
    ).toEqual({
      clientSecret: "&{esv.name}",
      password: "",
      usePassword: true,
      sharedSecret: "<masked>",
    });
    const long = `${"aB3-".repeat(100_000)} ${"k=v;".repeat(20_000)}`;
    const start = performance.now();
    maskText(long);
    expect(performance.now() - start).toBeLessThan(1500);
  });
});

describe("rawArrayElements (events written byte for byte)", () => {
  it("returns each element's exact text", () => {
    const a =
      '{"payload":{"m":"x \\u003c \\"y\\" ]}","n":1.50,"big":12345678901234567890},"type":"t"}';
    const b = '{"payload":"[47] text, with } and ]","type":"text/plain"}';
    const body = `{"resultCount":2,"pagedResultsCookie":"c","result":[${a},${b}],"x":[1,2]}`;
    expect(rawArrayElements(body, "result")).toEqual([a, b]);
  });

  it("puts an element that spans lines on one line, strings untouched", () => {
    const body = '{"result": [\n  {\n    "payload": "a  b\\nc",\n    "n": 1\n  }\n]}';
    expect(rawArrayElements(body, "result")).toEqual(['{"payload":"a  b\\nc","n":1}']);
  });

  it("returns undefined for anything else", () => {
    expect(rawArrayElements("[1,2]", "result")).toBeUndefined();
    expect(rawArrayElements('{"result":{}}', "result")).toBeUndefined();
    expect(rawArrayElements('{"result":[1,', "result")).toBeUndefined();
    expect(rawArrayElements('{"other":[1]}', "result")).toBeUndefined();
  });
});
