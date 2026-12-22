import { describe, expect, it } from "vitest";
import { allCommands } from "../../src/commands/index";
import { amCore, series } from "../fixtures/logs";
import {
  fakeTenant,
  LOG_KEY_ID,
  LOG_SECRET,
  PLATFORM,
  SA_ID,
  SA_JWK,
  signedToken,
  TOKEN_ENDPOINT,
} from "../fixtures/tenant";
import { TEST_NOW } from "../helpers";
import { useHarness } from "./harness";

/** A clock that moves when plog sleeps, so tail's --duration passes. */
function clock() {
  let t = Date.parse(TEST_NOW);
  return {
    now: () => new Date(t),
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}
const events = series(3, (t) => amCore(t, "INFO"));

const h = useHarness();

/**
 * Every built command, run against the fake tenant, with -v so the most output is printed.
 * Each entry: argv, and whether stdout is allowed to carry an access token (token get only).
 */
function scenario(keyFile: string): Array<[string[], boolean]> {
  const token = signedToken({ sub: SA_ID, exp: 2000000000 });
  return [
    [
      [
        "conn",
        "add",
        "dev",
        "--platform",
        PLATFORM,
        "--log-api-key",
        LOG_KEY_ID,
        "--log-api-secret",
        LOG_SECRET,
        "--sa-id",
        SA_ID,
        "--sa-jwk-file",
        keyFile,
      ],
      false,
    ],
    [["conn", "list"], false],
    [["conn", "show", "dev"], false],
    [["conn", "validate", "dev"], false],
    [["token", "get", "dev"], true],
    [["token", "get", "dev", "-f", "json"], true],
    [["token", "decode", token], false],
    [["token", "validate", token], false],
    [["search", "dev", "-c", "am-core", "--since", "1h"], false],
    [["tail", "dev", "-c", "am-core", "--duration", "6s"], false],
    [
      [
        "feed",
        "dev",
        "-c",
        "am-core",
        "--stdout",
        "--state",
        "feed-state.json",
        "--duration",
        "2m",
      ],
      false,
    ],
    [["ship", "filebeat"], false],
    [["skill", "install"], false],
    [["skill", "list"], false],
    [["skill", "show"], false],
    [["skill", "uninstall"], false],
    [["stats", "dev", "-c", "am-core", "--since", "1h"], false],
    [["trace", "dev", "tx-0001-abcdef", "--since", "1h"], false],
    [["changes", "dev", "--since", "1h", "--resolve"], false],
    [["patterns", "dev", "-c", "am-core", "--since", "1h", "--baseline", "1h"], false],
    [["incident", "dev", "--since", "1h"], false],
    [["watch", "dev", "--duration", "6s", "--backfill"], false],
    [["mark", "step-1"], false],
    [["conn", "delete", "dev", "--force"], false],
  ];
}

describe("safety (ADR 0003, design principle 2)", () => {
  it("the scenario covers every built command", () => {
    const built = allCommands()
      .filter((c) => c.run)
      .map((c) => c.path.join(" "));
    const runs = scenario("k").map(([argv]) => argv.join(" "));
    expect(built.filter((c) => !runs.some((r) => r === c || r.startsWith(`${c} `)))).toEqual([]);
  });

  it("every request is a GET, except the service-account token grant", async () => {
    const tenant = fakeTenant({ events, tail: [events] });
    const key = h.write("sa-key.json", JSON.stringify(SA_JWK));
    for (const [argv] of scenario(key)) {
      const r = await h.plog([...argv, "-v"], { tenant, io: clock() });
      expect(r.code, `${argv.join(" ")}\n${r.err}`).toBe(0);
    }
    expect(tenant.requests.length).toBeGreaterThan(0);
    for (const q of tenant.requests) {
      if (q.method !== "GET") expect(`${q.method} ${q.url}`).toBe(`POST ${TOKEN_ENDPOINT}`);
    }
  });

  it("no stored secret appears in any output, even with -v", async () => {
    const tenant = fakeTenant({ events, tail: [events] });
    const key = h.write("sa-key.json", JSON.stringify(SA_JWK));
    const secrets = [LOG_SECRET, SA_JWK.d, SA_JWK.p, SA_JWK.q] as string[];
    for (const [argv, tokenOnStdout] of scenario(key)) {
      const r = await h.plog([...argv, "-v"], { tenant, io: clock() });
      for (const s of secrets) {
        expect(r.out + r.err, `${argv.join(" ")} printed a secret`).not.toContain(s.slice(0, 16));
      }
      const assertion = tenant.requests.at(-1)?.form?.assertion;
      if (assertion) expect(r.out + r.err).not.toContain(assertion.slice(0, 40));
      if (!tokenOnStdout) expect(r.out).not.toMatch(/"access_token"/);
      expect(r.err).not.toMatch(/eyJ[\w-]{10,}\.eyJ/);
      for (const t of tenant.issued) {
        expect(r.err, `${argv.join(" ")} printed a token on stderr`).not.toContain(t.slice(-40));
        if (!tokenOnStdout) expect(r.out).not.toContain(t.slice(-40));
      }
    }
    expect(tenant.issued.length).toBeGreaterThan(0);
  });
});
