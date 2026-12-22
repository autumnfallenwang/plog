import { describe, expect, it } from "vitest";
import {
  fakeTenant,
  LOG_KEY_ID,
  LOG_SECRET,
  PLATFORM,
  SA_ID,
  SA_JWK,
  signedToken,
} from "../fixtures/tenant";
import { TEST_NOW } from "../helpers";
import { useHarness } from "./harness";

const h = useHarness();
const NOW = Date.parse(TEST_NOW) / 1000;

async function addDev(...more: string[]) {
  const key = h.write("sa-key.json", JSON.stringify(SA_JWK));
  const r = await h.plog([
    "conn",
    "add",
    "dev",
    "--platform",
    PLATFORM,
    "--sa-id",
    SA_ID,
    "--sa-jwk-file",
    key,
    "--no-validate",
    ...more,
  ]);
  expect(r.code).toBe(0);
}

describe("token get", () => {
  it("prints the bare token and nothing else", async () => {
    await addDev();
    const r = await h.plog(["token", "get", "dev"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toBe(`${r.tenant.issued[0]}\n`);
    expect(r.tenant.requests).toHaveLength(1);
    expect(r.tenant.requests[0]).toMatchObject({
      method: "POST",
      url: `${PLATFORM}/am/oauth2/access_token`,
      form: { scope: "fr:am:* fr:idm:*" },
    });
  });

  it("prints a header value with -f bearer", async () => {
    await addDev();
    const r = await h.plog(["token", "get", "dev", "-f", "bearer"]);
    expect(r.out).toBe(`Bearer ${r.tenant.issued[0]}\n`);
  });

  it("shows the granted scopes and the expiry with -f json", async () => {
    await addDev();
    const r = await h.plog(["token", "get", "dev", "-f", "json"]);
    expect(r.json).toEqual({
      access_token: r.tenant.issued[0],
      token_type: "Bearer",
      scope: "fr:am:* fr:idm:*",
      missing_scopes: [],
      expires_in: 899,
      expires_at: "2026-12-21T18:14:59Z",
    });
  });

  it("asks for other scopes with --scopes (spaces or commas)", async () => {
    await addDev();
    const tenant = fakeTenant({ allowedScopes: ["fr:am:*", "fr:idm:*", "fr:idc:esv:read"] });
    const r = await h.plog(["token", "get", "dev", "--scopes", "fr:am:*,fr:idc:esv:read"], {
      tenant,
    });
    expect(r.code).toBe(0);
    expect(tenant.requests[0]?.form?.scope).toBe("fr:am:* fr:idc:esv:read");
  });

  it("compares granted scopes in any order (the live tenant reorders them)", async () => {
    await addDev();
    const tenant = fakeTenant({
      allowedScopes: ["fr:am:*", "fr:idm:*", "fr:idc:esv:read"],
      reorderScope: true,
    });
    const r = await h.plog(
      ["token", "get", "dev", "-f", "json", "--scopes", "fr:am:* fr:idm:* fr:idc:esv:read"],
      { tenant },
    );
    expect(r.code).toBe(0);
    expect(r.json.scope).toBe("fr:idc:esv:read fr:am:* fr:idm:*");
    expect(r.json.missing_scopes).toEqual([]);
    expect(r.err).toBe("");
  });

  it("exits 3 when the tenant refuses a scope, naming what was asked", async () => {
    await addDev();
    const r = await h.plog(["token", "get", "dev", "--scopes", "fr:am:* fr:idc:esv:read"]);
    expect(r.code).toBe(3);
    expect(r.out).toBe("");
    expect(r.err).toMatch(/refused a scope for profile dev \(invalid_scope: .*fr:idc:esv:read/);
    expect(r.err).toMatch(/Asked for: fr:am:\* fr:idc:esv:read/);
    expect(r.err).toMatch(/try: {2}plog token get dev\n/);
  });

  it("warns about a scope the tenant left out", async () => {
    await addDev();
    const tenant = fakeTenant({ extraScopes: "drop" });
    const r = await h.plog(
      ["token", "get", "dev", "-f", "json", "--scopes", "fr:am:* fr:idc:esv:read"],
      { tenant },
    );
    expect(r.code).toBe(0);
    expect(r.json.missing_scopes).toEqual(["fr:idc:esv:read"]);
    expect(r.err).toBe("warning: not granted: fr:idc:esv:read (granted: fr:am:*).\n");
  });

  it("says null when the tenant doesn't state the scopes", async () => {
    await addDev();
    const r = await h.plog(["token", "get", "dev", "-f", "json"], {
      tenant: fakeTenant({ omitScope: true }),
    });
    expect(r.json).toMatchObject({ scope: null, missing_scopes: [] });
  });

  it("refuses an empty --scopes", async () => {
    await addDev();
    const r = await h.plog(["token", "get", "dev", "--scopes", " "]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--scopes is empty/);
  });

  it("refuses a profile without a service account, with the commands to add one", async () => {
    await h.plog(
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
      ],
      {},
    );
    const r = await h.plog(["token", "get", "dev"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/profile dev has no service account/);
    expect(r.err).toContain("try:  plog conn delete dev --force");
    expect(r.err).toContain(
      `plog conn add dev --platform ${PLATFORM} --log-api-key ${LOG_KEY_ID} --log-api-secret <secret> --sa-id <sa-id> --sa-jwk-file ./sa-key.json`,
    );
    expect(r.err).not.toContain(LOG_SECRET);
    expect(r.tenant.requests).toEqual([]);
  });

  it("uses a key given only by variable, and says which variable when it's missing", async () => {
    const env = { PLOG_DEV_SA_JWK: JSON.stringify(SA_JWK) };
    const add = await h.plog(
      ["conn", "add", "dev", "--platform", PLATFORM, "--sa-id", SA_ID, "--no-validate"],
      { env },
    );
    expect(add.code).toBe(0);
    expect(h.stored()?.profiles.dev).toEqual({ platform: PLATFORM, sa_id: SA_ID });
    expect((await h.plog(["token", "get", "dev"], { env })).code).toBe(0);

    const missing = await h.plog(["token", "get", "dev"]);
    expect(missing.code).toBe(2);
    expect(missing.err).toMatch(/has no key[\s\S]*PLOG_DEV_SA_JWK isn't set/);
    const bad = await h.plog(["token", "get", "dev"], { env: { PLOG_DEV_SA_JWK: "{oops" } });
    expect(bad.code).toBe(2);
    expect(bad.err).toMatch(/the service-account key from PLOG_DEV_SA_JWK isn't valid JSON/);
  });

  it("prints the grant with -v, never the assertion", async () => {
    await addDev();
    const r = await h.plog(["token", "get", "dev", "-v"]);
    expect(r.err).toMatch(
      /POST https:\/\/tenant\.example\.com\/am\/oauth2\/access_token\n {2}200 in/,
    );
    expect(r.err).toMatch(/granted: fr:am:\* fr:idm:\*; expires 2026-12-21T18:14:59Z/);
    const assertion = r.tenant.requests[0]?.form?.assertion as string;
    expect(r.err).not.toContain(assertion.slice(0, 20));
  });
});

describe("token decode", () => {
  const token = signedToken({ sub: SA_ID, scope: ["fr:am:*"], iat: NOW, exp: NOW + 899 });

  it("prints header, claims and the times in UTC", async () => {
    const r = await h.plog(["token", "decode", token]);
    expect(r.code).toBe(0);
    expect(r.json).toEqual({
      header: { typ: "JWT", alg: "RS256", kid: "tenant-key" },
      claims: { sub: SA_ID, scope: ["fr:am:*"], iat: NOW, exp: NOW + 899 },
      issued_at: "2026-12-21T18:00:00Z",
      expires_at: "2026-12-21T18:14:59Z",
    });
  });

  it("takes what token get -f bearer prints", async () => {
    const r = await h.plog(["token", "decode", `Bearer ${token}`]);
    expect(r.json.claims.sub).toBe(SA_ID);
  });

  it("reads the token from stdin with -", async () => {
    const r = await h.plog(["token", "decode", "-"], {
      io: { readStdin: async () => `${token}\n` },
    });
    expect(r.code).toBe(0);
    expect(r.json.claims.sub).toBe(SA_ID);
  });

  // The live tenant's service-account tokens are encrypted (M3 live check): decode says so and
  // points at -f json, never at the pipe that just failed.
  it("explains that token get's encrypted token can't be decoded", async () => {
    await addDev();
    const got = await h.plog(["token", "get", "dev"]);
    expect(got.out.trim().split(".")).toHaveLength(5);
    for (const command of ["decode", "validate"]) {
      const r = await h.plog(["token", command, "-"], {
        io: { readStdin: async () => got.out },
      });
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/not a JWT: it's an encrypted token \(JWE, five parts\)/);
      expect(r.err).toMatch(
        /plog token get's included[\s\S]*try: {2}plog token get <name> -f json\n$/,
      );
      expect(r.err).not.toContain(got.out.trim().slice(0, 40));
    }
  });

  it.each([
    [
      "an opaque token",
      "abc123",
      /a JWT has three parts separated by dots; this has 1\.\n {2}It looks like an opaque token[^\n]*\n$/,
    ],
    [
      "two parts",
      "a.b",
      /this has 2[\s\S]*cut short[\s\S]*try: {2}plog token decode - < \.\/token\.txt/,
    ],
    ["a JWE", "a.b.c.d.e", /encrypted token \(JWE[\s\S]*try: {2}plog token get <name> -f json/],
    [
      "a header that isn't JSON",
      "bm90IGpzb24.e30.x",
      /first part isn't base64url-encoded JSON[\s\S]*try: {2}plog token decode - < \.\/token\.txt/,
    ],
  ])("refuses %s (exit 2)", async (_, input, message) => {
    const r = await h.plog(["token", "decode", input]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(message);
    expect(r.err).not.toMatch(/plog token get dev \| /);
  });
});

describe("token validate", () => {
  it("passes a fresh token", async () => {
    const t = signedToken({ sub: SA_ID, iat: NOW, exp: NOW + 899 });
    const r = await h.plog(["token", "validate", t]);
    expect(r.code).toBe(0);
    expect(r.json).toEqual({
      valid: true,
      problems: [],
      expires_at: "2026-12-21T18:14:59Z",
      seconds_left: 899,
      issued_at: "2026-12-21T18:00:00Z",
    });
  });

  it("reports an expired token and still exits 0", async () => {
    const t = signedToken({ sub: SA_ID, exp: NOW - 3 * 3600 });
    const r = await h.plog(["token", "validate", t]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({
      valid: false,
      problems: ["expired 3 h ago"],
      seconds_left: -10800,
    });
  });

  it("reports no exp, a future nbf, and alg none", async () => {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const t = `${enc({ alg: "none" })}.${enc({ nbf: NOW + 120 })}.`;
    const r = await h.plog(["token", "validate", t]);
    expect(r.json.valid).toBe(false);
    expect(r.json.problems).toEqual([
      "unsigned (alg none or missing)",
      "no exp claim: its expiry can't be checked",
      "not valid until 2026-12-21T18:02:00Z (2 min from now)",
    ]);
  });
});
