import { describe, expect, it } from "vitest";
import { allCommands } from "../../src/commands/index";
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
import { useHarness } from "./harness";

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
    [["conn", "delete", "dev", "--force"], false],
  ];
}

describe("safety (ADR 0003, design principle 2)", () => {
  it("the scenario covers every built command", () => {
    const built = allCommands()
      .filter((c) => c.run)
      .map((c) => c.path.join(" "));
    const covered = new Set(scenario("k").map(([argv]) => argv.slice(0, 2).join(" ")));
    expect(built.filter((c) => !covered.has(c))).toEqual([]);
  });

  it("every request is a GET, except the service-account token grant", async () => {
    const tenant = fakeTenant();
    const key = h.write("sa-key.json", JSON.stringify(SA_JWK));
    for (const [argv] of scenario(key)) {
      const r = await h.plog([...argv, "-v"], { tenant });
      expect(r.code, `${argv.join(" ")}\n${r.err}`).toBe(0);
    }
    expect(tenant.requests.length).toBeGreaterThan(0);
    for (const q of tenant.requests) {
      if (q.method !== "GET") expect(`${q.method} ${q.url}`).toBe(`POST ${TOKEN_ENDPOINT}`);
    }
  });

  it("no stored secret appears in any output, even with -v", async () => {
    const tenant = fakeTenant();
    const key = h.write("sa-key.json", JSON.stringify(SA_JWK));
    const secrets = [LOG_SECRET, SA_JWK.d, SA_JWK.p, SA_JWK.q] as string[];
    for (const [argv, tokenOnStdout] of scenario(key)) {
      const r = await h.plog([...argv, "-v"], { tenant });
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
