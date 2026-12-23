import { describe, expect, it } from "vitest";
import { amObject, environmentObject, readChanges, restarts } from "../../src/core/changes";
import type { StoredProfile } from "../../src/core/config";
import { diff, newDuplicates } from "../../src/core/diff";
import type { Io } from "../../src/core/io";
import type { LogEvent } from "../../src/core/logapi";
import { resolveNames } from "../../src/core/names";
import { shortLogger, timeline, traceLine, transactionRoot } from "../../src/core/trace";
import {
  ago,
  amAccess,
  amBoot,
  amConfig,
  amMessage,
  type FakeEvent,
  idmConfig,
  idmReady,
  nodeLogin,
  request,
  treeLogin,
} from "../fixtures/logs";
import { PLATFORM, SA_ID, SA_JWK } from "../fixtures/tenant";
import { TEST_NOW } from "../helpers";

const U = "11111111-2222-4333-8444-555555555555";
const read = (events: FakeEvent[]) => readChanges(events as unknown as LogEvent[]);

describe("the root of a transaction id (seen live in these forms)", () => {
  it.each([
    [U, U],
    [`${U}/0`, U],
    [`${U}/0/1/2`, U],
    [`${U}-1234`, U],
    [`${U}-request-3/0/1`, U],
    [
      "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01/0",
      "0123456789abcdef0123456789abcdef",
    ],
    ["my-own-id-7/0", "my-own-id-7"],
  ])("%s → %s", (id, root) => expect(transactionRoot(id)).toBe(root));
});

describe("the timeline", () => {
  const at = (s: number) => ago(10, s);
  const lines = (events: FakeEvent[]) => events.map((e) => traceLine(e as unknown as LogEvent));

  it("says what matters, folds debug lines, and counts repeats", () => {
    const events = [
      request(at(0), "POST", "https://t.example/am/json/authenticate", "200", {
        source: "idm-access",
      }),
      ...[1, 2, 3].map((s) => amMessage(at(s), `step ${s}`, { level: "DEBUG" })),
      nodeLogin(at(4), "Get Session", "false"),
      amMessage(at(5), "Node failed", { exception: "a.B: x\nCaused by: c.D: deep" }),
      amMessage(at(5), "Node failed", { exception: "a.B: x\nCaused by: c.D: deep" }),
      treeLogin(at(6), "FAILED"),
    ];
    const t = timeline(lines(events), 60).lines.map((l) => l.replace(/^\S+ /, ""));
    expect(t).toEqual([
      "idm-access  access POST /am/json/authenticate → 200 (12 ms)",
      "…  3 quieter lines: Widget ×3",
      "am-authentication  AM-NODE-LOGIN-COMPLETED Login Get Session → false",
      "am-core  ERROR Widget: Node failed ← a.B: x (root cause: c.D: deep) ×2",
      "am-authentication  AM-TREE-LOGIN-COMPLETED Login → FAILED",
    ]);
  });

  it("keeps errors and results when there is no room, and says how much it left out", () => {
    const steps = Array.from({ length: 30 }, (_, i) => nodeLogin(at(i), `Node ${i}`, "true"));
    const t = timeline(
      lines([...steps, amMessage(at(40), "Broke"), treeLogin(at(41), "FAILED")]),
      5,
    );
    expect(t.lines).toHaveLength(5);
    expect(t.lines.at(-1)).toContain("→ FAILED");
    expect(t.lines.at(-2)).toContain("Broke");
    expect(t.leftOut).toBe(27);
  });

  it("names a script by its own name", () => {
    expect(shortLogger(`scripts.AUTHENTICATION_TREE_DECISION_NODE.${U}.(My Script)`)).toBe(
      "script My Script",
    );
    expect(shortLogger("org.example.am.Widget")).toBe("Widget");
  });
});

describe("diffs of IDM config", () => {
  it("names what was added, removed and changed, and ignores bookkeeping", () => {
    expect(
      diff(
        { _rev: "1", a: 1, gone: true, deep: { x: "old", same: 1 } },
        { _rev: "2", a: 1, deep: { x: "new", same: 1 }, more: [1] },
      ),
    ).toEqual([
      { path: "/gone", from: "true" },
      { path: "/deep/x", from: "old", to: "new" },
      { path: "/more", to: "[1]" },
    ]);
    expect(diff({ _rev: "1", a: 1 }, { _rev: "2", a: 1 })).toEqual([]);
  });

  it("shows values as they are, but encrypted ones; with mask no secret, at any depth", () => {
    const [was, is] = ["hunter2-old", "hunter2-new"];
    const of = (mask: boolean) =>
      JSON.stringify(
        diff(
          {
            configurationProperties: {
              password: was,
              bindPassword: { $crypto: { v: "AAA" } },
            },
            old: { clientSecret: "s3cr3t-gone" },
            apiKey: "&{esv.key}",
          },
          {
            configurationProperties: {
              password: is,
              bindPassword: { $crypto: { v: "BBB" } },
            },
            added: { nested: [{ clientSecret: "s3cr3t-new", user: "demo@example.com" }] },
            apiKey: "&{esv.other}",
          },
          mask,
        ),
      );
    const plain = of(false);
    for (const s of [
      "hunter2-old",
      "hunter2-new",
      "s3cr3t-gone",
      "s3cr3t-new",
      "demo@example.com",
    ]) {
      expect(plain).toContain(s);
    }
    expect(plain).toContain("<encrypted>");
    expect(plain).not.toMatch(/AAA|BBB|<masked>/);
    const text = of(true);
    for (const s of ["hunter2", "s3cr3t", "AAA", "BBB", "demo@example.com"]) {
      expect(text).not.toContain(s);
    }
    expect(text).toContain("<encrypted>");
    // A placeholder isn't the secret, and which one is used matters.
    expect(text).toContain("&{esv.other}");
  });

  it("counts the lines of a changed script instead of printing it", () => {
    expect(diff({ source: "a\nb\nc" }, { source: "a\nB\nc\nd" })).toEqual([
      { path: "/source", from: "3 lines", to: "4 lines (+2 −1)" },
    ]);
  });

  it("names a list's new entries, not every entry after them", () => {
    const [a, b, c] = [{ n: "a" }, { n: "b" }, { n: "c" }];
    expect(diff({ l: [a, b] }, { l: [c, a, b] })).toEqual([{ path: "/l/0", to: '{"n":"c"}' }]);
    expect(diff({ l: [a, b, c] }, { l: [a, c] })).toEqual([{ path: "/l/1", from: '{"n":"b"}' }]);
  });

  it("finds an entry a list now holds twice", () => {
    const m = { subject: "x", roles: ["r"] };
    expect(newDuplicates({ f: { map: [m] } }, { f: { map: [m, m] } })).toEqual([
      "/f/map/1 = /f/map/0",
    ]);
    expect(newDuplicates({ map: [m, m] }, { map: [m, m, { subject: "y" }] })).toEqual([]);
    expect(newDuplicates({ xs: [1] }, { xs: [1, 1] })).toEqual([]);
  });
});

describe("changes", () => {
  it("names AM objects from their LDAP name", () => {
    const dn = (first: string, service: string) =>
      `ou=${first},ou=default,ou=OrganizationConfig,ou=1.0,ou=${service},ou=services,o=alpha`;
    expect(amObject(dn("Login\\, new", "authenticationTreesService"))).toMatchObject({
      name: "Login, new",
      type: "journey",
    });
    expect(amObject(dn(U, "PageNode"))).toMatchObject({ type: "node", service: "PageNode" });
    expect(
      amObject(`ou=${U},ou=scriptConfigurations,${dn("x", "ScriptingService").slice(5)}`),
    ).toMatchObject({
      name: U,
      type: "script",
    });
  });

  it.each([
    ["PUT", "/environment/variables/esv-a", "esv-variable", "esv-a", "SET"],
    ["DELETE", "/environment/variables/esv-a", "esv-variable", "esv-a", "DELETE"],
    ["POST", "/environment/secrets/esv-b/versions", "esv-secret", "esv-b", "NEW VERSION"],
    [
      "POST",
      "/environment/secrets/esv-b/versions/2",
      "esv-secret",
      "esv-b",
      "SET STATUS OF VERSION 2",
    ],
    ["POST", "https://t.example/environment/startup?x=1", "restart", "AM and IDM", "RESTART"],
    ["PUT", "/environment/direct-configuration/session/apply", "direct-config", "session", "APPLY"],
    ["POST", "/environment/promotion/promote", "promotion", "promote", "POST"],
    ["POST", "/keys", "log-key", "/keys", "CREATE"],
  ])("%s %s is %s", (method, path, type, name, op) => {
    expect(environmentObject(method, path)).toEqual({ type, name, op });
  });

  it("makes one change of a journey save, naming the nodes that differ", () => {
    const o = { txid: "save-1" };
    const { changes } = read([
      amConfig(ago(10), "PageNode", "n1", [], o),
      amConfig(ago(10), "PageNode", "n2", ["pageHeader", "lastModifiedDate"], o),
      amConfig(ago(10), "MessageNode", "n3", undefined, { ...o, operation: "CREATE" }),
      amConfig(ago(10), "authenticationTreesService", "Login", ["nodes"], o),
      amConfig(ago(9), "authenticationTreesService", "Reset", [], { txid: "save-2" }),
      amConfig(ago(9), "PageNode", "n9", ["lastModifiedDate"], { txid: "save-2" }),
    ]);
    expect(changes).toHaveLength(2);
    expect(changes[0]).toMatchObject({
      type: "journey",
      object: "Login",
      fields: ["nodes"],
      nodes: { written: 3, changed: ["PageNode(pageHeader)", "CREATE MessageNode"] },
      flags: [],
    });
    expect(changes[1]).toMatchObject({
      object: "Reset",
      flags: [expect.stringMatching(/^no_change/)],
    });
  });

  it("makes one change of nodes saved together without their journey", () => {
    const o = { txid: "save-3" };
    const { changes } = read([
      amConfig(ago(10), "PageNode", "n1", ["pageHeader"], o),
      amConfig(ago(10), "MessageNode", "n2", [], o),
      amConfig(ago(10), "ScriptingService", "s1", ["script"], o),
      amConfig(ago(9), "PageNode", "n1", ["stage"], { txid: "save-4" }),
    ]);
    expect(changes).toMatchObject([
      { type: "node", object: "2 nodes", nodes: { written: 2, changed: ["PageNode(pageHeader)"] } },
      { type: "script", object: "s1" },
      { type: "node", object: "PageNode n1", fields: ["stage"] },
    ]);
  });

  it("flags a full replace, a duplicate, a save without a change, and a refused write", () => {
    const before = { _id: "repo.ds", a: {}, b: {}, c: {}, d: {}, resourceMapping: { x: 1 } };
    const m = { subject: "s" };
    const { changes } = read([
      idmConfig(ago(9), "repo.ds", before, { _id: "repo.ds", resourceMapping: { x: 1 } }),
      idmConfig(ago(8), "authentication", { map: [m] }, { map: [m, m] }, "PATCH"),
      idmConfig(ago(7), "endpoint/x", { a: 1 }, { a: 1 }),
      request(ago(6), "DELETE", "/environment/variables/esv-a", "403", { source: "esv-access" }),
      request(ago(5), "GET", "/environment/variables/esv-a", "200", { source: "esv-access" }),
      amAccess(ago(4)),
    ]);
    expect(changes.map((c) => [c.type, c.object, c.flags[0]])).toEqual([
      ["repo", "repo.ds", "full_replace: 4 of 5 top-level keys removed"],
      ["authentication", "authentication", "duplicate_entry: /map/1 = /map/0"],
      ["endpoint", "x", "no_change: the object is the same before and after"],
      ["esv-variable", "esv-a", "failed: HTTP 403"],
    ]);
  });

  it("matches restarts with what came up after, and lists the starts nobody asked for", () => {
    const { changes, starts } = read([
      request(ago(120), "POST", "/environment/startup", "200", { source: "esv-access" }),
      idmReady(ago(116)),
      idmReady(ago(114)),
      amBoot(ago(112)),
      idmReady(ago(40)),
      idmReady(ago(35)),
    ]);
    expect(restarts(changes, starts)).toMatchObject([
      { asked: ago(120), idm_ready: ["+4m", "+6m"], am_started: ["+8m"] },
      { idm_ready: [ago(40), ago(35)], am_started: [] },
    ]);
  });
});

describe("names for ids (changes --resolve)", () => {
  const profile = { platform: PLATFORM, sa_id: SA_ID, sa_jwk: SA_JWK } as unknown as StoredProfile;
  const V = "22222222-2222-4333-8444-555555555555";
  const lookup = async (answers: Record<string, [number, unknown]>, people: string[]) => {
    const asked: string[] = [];
    const io = {
      env: {},
      now: () => new Date(TEST_NOW),
      sleep: async () => {},
      err: () => {},
      fetch: async (url: string, init?: { method?: string }) => {
        const path = new URL(url).pathname;
        asked.push(`${init?.method ?? "GET"} ${path.replace(/[0-9a-f-]{36}$/, "")}`);
        const [status, body] = path.endsWith("access_token")
          ? [200, { access_token: "x", scope: "fr:idm:* fr:am:*" }]
          : (answers[path.replace(/^.*\/(\w+)\/([0-9a-f-]{36})$/, "$1/$2")] ?? [404, {}]);
        return new Response(JSON.stringify(body), { status });
      },
    } as unknown as Io;
    const stats = { requests: 0, rateLimitWaits: 0 };
    const scripts = [{ id: U, realm: "/alpha" }];
    const got = await resolveNames(io, "dev", profile, { people, scripts }, false, stats);
    return { got, asked };
  };

  it("names scripts and realm users, and asks for admins once when refused", async () => {
    const { got, asked } = await lookup(
      {
        [`teammember/${U}`]: [403, {}],
        [`svcacct/${U}`]: [403, {}],
        [`alpha_user/${V}`]: [200, { givenName: "Sam", sn: "Doe" }],
        [`scripts/${U}`]: [200, { name: "My Script" }],
      },
      [U, V],
    );
    expect(got.names.get(V)).toBe("Sam Doe");
    expect(got.names.get(U)).toBe("My Script");
    expect(asked.filter((a) => a.includes("teammember"))).toHaveLength(1);
    expect(asked.filter((a) => !a.startsWith("GET"))).toEqual(["POST /am/oauth2/access_token"]);
  });

  it("says why admins stay ids", async () => {
    const { got } = await lookup({ [`teammember/${V}`]: [403, {}] }, [V]);
    expect(got).toMatchObject({ unknown: 2, problem: expect.stringContaining("403") });
  });
});
