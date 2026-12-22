import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  fakeTenant,
  LOG_KEY_ID,
  LOG_SECRET,
  OTHER_JWK,
  PLATFORM,
  SA_ID,
  SA_JWK,
  SOURCES,
} from "../fixtures/tenant";
import { useHarness } from "./harness";

const h = useHarness();
const posix = process.platform !== "win32";

const LOG = ["--log-api-key", LOG_KEY_ID, "--log-api-secret", LOG_SECRET];
const addDev = (...more: string[]) => ["conn", "add", "dev", "--platform", PLATFORM, ...more];

function keyFile(jwk: Record<string, unknown> = SA_JWK, name = "sa-key.json"): string {
  return h.write(name, JSON.stringify(jwk));
}

describe("conn add", () => {
  it("saves a profile with a log key after checking it against the tenant", async () => {
    const r = await h.plog(addDev(...LOG));
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.json).toEqual({
      command: "conn add",
      conn: "dev",
      saved: true,
      platform: PLATFORM,
      description: null,
      log_key: { status: "ok", sources: SOURCES },
      service_account: null,
      file: join(h.home, "connections.json"),
    });
    expect(h.stored()).toEqual({
      version: 1,
      profiles: {
        dev: { platform: PLATFORM, log_api_key: LOG_KEY_ID, log_api_secret: LOG_SECRET },
      },
    });
    expect(r.tenant.requests).toHaveLength(1);
    expect(r.tenant.requests[0]).toMatchObject({
      method: "GET",
      url: `${PLATFORM}/monitoring/logs/sources`,
      headers: { "x-api-key": LOG_KEY_ID, "x-api-secret": LOG_SECRET },
    });
    const cache = JSON.parse(readFileSync(join(h.home, "cache", "sources-dev.json"), "utf8"));
    expect(cache).toEqual({
      conn: "dev",
      fetched_at: "2026-12-21T18:00:00.000Z",
      sources: SOURCES,
    });
  });

  it.skipIf(!posix)("keeps the profile file owner-only", async () => {
    await h.plog(addDev(...LOG));
    expect(statSync(join(h.home, "connections.json")).mode & 0o777).toBe(0o600);
  });

  it("saves a service account after a token grant (the only POST)", async () => {
    const r = await h.plog(addDev(...LOG, "--sa-id", SA_ID, "--sa-jwk-file", keyFile()));
    expect(r.code).toBe(0);
    expect(r.json.service_account).toEqual({
      status: "ok",
      scope: "fr:am:* fr:idm:*",
      expires_in: 899,
    });
    expect(r.tenant.requests.map((q) => q.method)).toEqual(["GET", "POST"]);
    expect(r.tenant.requests[1]?.form).toMatchObject({
      client_id: "service-account",
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      scope: "fr:am:* fr:idm:*",
    });
    expect(h.stored()?.profiles.dev).toMatchObject({ sa_id: SA_ID, sa_jwk: SA_JWK });
  });

  it("takes the key as a JSON string too", async () => {
    const r = await h.plog(addDev("--sa-id", SA_ID, "--sa-jwk", JSON.stringify(SA_JWK)));
    expect(r.code).toBe(0);
    expect(r.json.log_key).toBeNull();
    expect(r.json.service_account.status).toBe("ok");
  });

  it("saves nothing when the tenant refuses the log key (exit 3)", async () => {
    const r = await h.plog(addDev("--log-api-key", LOG_KEY_ID, "--log-api-secret", "wrong"));
    expect(r.code).toBe(3);
    expect(r.json.saved).toBe(false);
    expect(r.json.log_key.status).toBe("refused");
    expect(r.err).toMatch(
      /refused the log API key of profile dev \(HTTP 401\); profile dev was not saved/,
    );
    expect(r.err).toMatch(/--no-validate/);
    expect(h.stored()).toBeUndefined();
  });

  it("checks both credentials and says which one the tenant refused", async () => {
    const r = await h.plog(addDev(...LOG, "--sa-id", SA_ID, "--sa-jwk-file", keyFile(OTHER_JWK)));
    expect(r.code).toBe(3);
    expect(r.json.log_key.status).toBe("ok");
    expect(r.json.service_account).toMatchObject({ status: "refused" });
    expect(r.json.service_account.error).toMatch(/invalid_client/);
    expect(h.stored()).toBeUndefined();
  });

  it("saves without any request with --no-validate", async () => {
    const r = await h.plog(addDev(...LOG, "--no-validate"));
    expect(r.code).toBe(0);
    expect(r.json.log_key).toEqual({ status: "not checked" });
    expect(r.tenant.requests).toEqual([]);
    expect(h.stored()?.profiles.dev).toBeDefined();
    expect(existsSync(join(h.home, "cache", "sources-dev.json"))).toBe(false);
  });

  it("retries a failing tenant with backoff, then exits 4 without saving", async () => {
    const tenant = fakeTenant({
      failures: [{ path: "/monitoring/logs/sources", status: 503, times: 9 }],
    });
    const r = await h.plog(addDev(...LOG), { tenant });
    expect(r.code).toBe(4);
    expect(r.io.waits).toEqual([1000, 2000, 4000]);
    expect(tenant.requests).toHaveLength(4);
    expect(r.json.log_key.status).toBe("failed");
    expect(r.err).toMatch(/couldn't get the log source list from tenant\.example\.com: HTTP 503/);
    expect(h.stored()).toBeUndefined();
  });

  it("keeps a secret given only by variable out of the file", async () => {
    const r = await h.plog(addDev("--log-api-key", LOG_KEY_ID), {
      env: { PLOG_DEV_LOG_API_SECRET: LOG_SECRET },
    });
    expect(r.code).toBe(0);
    expect(h.stored()?.profiles.dev).toEqual({ platform: PLATFORM, log_api_key: LOG_KEY_ID });
  });

  it("warns when a variable will override the secret being saved", async () => {
    const r = await h.plog(addDev(...LOG), { env: { PLOG_DEV_LOG_API_SECRET: "another" } });
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/warning: PLOG_DEV_LOG_API_SECRET is set, so later commands use it/);
  });

  it("refuses a key id without a secret, naming the variable", async () => {
    const r = await h.plog(addDev("--log-api-key", LOG_KEY_ID));
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/log API key test-log-key-0001 has no secret/);
    expect(r.err).toMatch(/PLOG_DEV_LOG_API_SECRET=<secret> plog conn add dev/);
    expect(r.tenant.requests).toEqual([]);
  });

  it("refuses a secret without its key id", async () => {
    const r = await h.plog(addDev("--log-api-secret", LOG_SECRET));
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/without its key id/);
  });

  it("refuses a profile without any credential", async () => {
    const r = await h.plog(addDev());
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/needs a log API key, a service account, or both/);
  });

  it("refuses a key without the account id, and an id without a key", async () => {
    const a = await h.plog(addDev("--sa-jwk-file", keyFile()));
    expect(a.code).toBe(2);
    expect(a.err).toMatch(/without the account's id/);
    const b = await h.plog(addDev("--sa-id", SA_ID));
    expect(b.code).toBe(2);
    expect(b.err).toMatch(/has no key[\s\S]*PLOG_DEV_SA_JWK/);
  });

  it("refuses both --sa-jwk-file and --sa-jwk", async () => {
    const r = await h.plog(
      addDev("--sa-id", SA_ID, "--sa-jwk-file", keyFile(), "--sa-jwk", JSON.stringify(SA_JWK)),
    );
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--sa-jwk-file or --sa-jwk, not both/);
  });

  it("needs --platform", async () => {
    const r = await h.plog(["conn", "add", "dev", ...LOG]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/needs --platform/);
  });

  it.each([
    ["http://tenant.example.com", /must use https:\/\//, "https://tenant.example.com"],
    ["https://tenant.example.com/am/console", /without a path/, "https://tenant.example.com"],
    ["tenant.example.com", /isn't a URL/, "https://tenant.example.com"],
  ])("refuses --platform %s with the fixed URL", async (platform, message, fixed) => {
    const r = await h.plog(["conn", "add", "dev", "--platform", platform, ...LOG]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(message);
    expect(r.err).toContain(`try:  plog conn add dev --platform ${fixed}`);
  });

  it("drops a trailing slash from --platform", async () => {
    const r = await h.plog(["conn", "add", "dev", "--platform", `${PLATFORM}/`, ...LOG]);
    expect(r.code).toBe(0);
    expect(r.json.platform).toBe(PLATFORM);
  });

  it.each([["dev.1"], ["my dev"], ["_dev"]])("refuses the name %s", async (name) => {
    const r = await h.plog(["conn", "add", name, "--platform", PLATFORM, ...LOG]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/can't be a profile name/);
  });

  it("never overwrites a profile", async () => {
    await h.plog(addDev(...LOG));
    const r = await h.plog(addDev(...LOG));
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/profile dev already exists/);
    expect(r.err).toMatch(/try: {2}plog conn delete dev --force/);
  });

  it("refuses a name whose variables clash with another profile's", async () => {
    await h.plog(["conn", "add", "a-b", "--platform", PLATFORM, ...LOG]);
    const r = await h.plog(["conn", "add", "a_b", "--platform", PLATFORM, ...LOG]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/clashes with a-b[\s\S]*PLOG_A_B_LOG_API_SECRET/);
  });

  it.each([
    ["not JSON", "{not json", /isn't valid JSON/],
    ["a public key", JSON.stringify({ kty: "RSA", n: "abc", e: "AQAB" }), /is a public key/],
    ["an EC key", JSON.stringify({ kty: "EC", crv: "P-256", d: "x" }), /not an RSA key/],
    [
      "a damaged key",
      JSON.stringify({ ...SA_JWK, n: "AQAB", p: undefined }),
      /can't be loaded as an RSA private key/,
    ],
  ])("refuses %s as the service-account key, without quoting it", async (_, text, message) => {
    const r = await h.plog(addDev("--sa-id", SA_ID, "--sa-jwk-file", h.write("key.json", text)));
    expect(r.code).toBe(2);
    expect(r.err).toMatch(message);
    expect(r.err).not.toContain(text.slice(0, 8));
    expect(r.tenant.requests).toEqual([]);
  });
});

describe("conn add --from-file (pctl's YAML)", () => {
  // pctl's real files quote every value, and its JWK can run over two lines.
  const jwkText = JSON.stringify(SA_JWK).replace(',"e":', ',\n  "e":');
  const pctlFile = () =>
    h.write(
      "dev-conn.yaml",
      [
        `platform: "${PLATFORM}"`,
        `sa_id: "${SA_ID}"`,
        `sa_jwk: '${jwkText}'`,
        `log_api_key: "${LOG_KEY_ID}"`,
        `log_api_secret: "${LOG_SECRET}"`,
        `description: "Dev tenant"`,
        `admin_username: "someone"`,
        `admin_password: "${LOG_SECRET}"`,
        "",
      ].join("\n"),
    );

  it("reads a pctl connection file unchanged, ignoring the admin fields", async () => {
    const r = await h.plog(["conn", "add", "dev", "--from-file", pctlFile()]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({
      saved: true,
      description: "Dev tenant",
      log_key: { status: "ok" },
      service_account: { status: "ok" },
    });
    expect(r.err).toMatch(
      /warning: ignored admin_username and admin_password .*never stores admin passwords/,
    );
    expect(h.stored()?.profiles.dev).toEqual({
      platform: PLATFORM,
      description: "Dev tenant",
      log_api_key: LOG_KEY_ID,
      log_api_secret: LOG_SECRET,
      sa_id: SA_ID,
      sa_jwk: SA_JWK,
    });
  });

  it("lets options on the command line win over the file", async () => {
    const r = await h.plog([
      "conn",
      "add",
      "dev",
      "--from-file",
      pctlFile(),
      "--description",
      "from the option",
      "--no-validate",
    ]);
    expect(r.json.description).toBe("from the option");
  });

  it("reads sa_jwk_file relative to the YAML file, and a JWK written as a mapping", async () => {
    h.write("conf/keys/sa.json", JSON.stringify(SA_JWK));
    const rel = h.write(
      "conf/dev.yaml",
      `platform: ${PLATFORM}\nsa_id: ${SA_ID}\nsa_jwk_file: keys/sa.json\n`,
    );
    expect((await h.plog(["conn", "add", "dev", "--from-file", rel])).code).toBe(0);

    const mapping = Object.entries(SA_JWK)
      .map(([k, v]) => `  ${k}: "${v}"`)
      .join("\n");
    const map = h.write(
      "map.yaml",
      `platform: ${PLATFORM}\nsa_id: ${SA_ID}\nsa_jwk:\n${mapping}\n`,
    );
    const r = await h.plog(["conn", "add", "prod", "--from-file", map]);
    expect(r.code).toBe(0);
    expect(h.stored()?.profiles.prod?.sa_jwk).toEqual(SA_JWK);
  });

  it("keeps all-digit values as text", async () => {
    const f = h.write(
      "n.yaml",
      `platform: ${PLATFORM}\nlog_api_key: 0012345\nlog_api_secret: 1e10\n`,
    );
    await h.plog(["conn", "add", "dev", "--from-file", f, "--no-validate"]);
    expect(h.stored()?.profiles.dev).toMatchObject({
      log_api_key: "0012345",
      log_api_secret: "1e10",
    });
  });

  it("warns about unknown keys with a suggestion", async () => {
    const f = h.write("u.yaml", `platform: ${PLATFORM}\nlog_api_key: k\nlog_api_secrt: s\n`);
    const r = await h.plog(["conn", "add", "dev", "--from-file", f], {
      env: { PLOG_DEV_LOG_API_SECRET: "s" },
      io: {},
    });
    expect(r.err).toMatch(/ignored unknown key log_api_secrt .*did you mean log_api_secret\?/);
  });

  it("reports bad YAML by line and column, never by content", async () => {
    const f = h.write("bad.yaml", `platform: ${PLATFORM}\nlog_api_secret: "${LOG_SECRET}\n`);
    const r = await h.plog(["conn", "add", "dev", "--from-file", f]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/isn't valid YAML \(line \d+, column \d+\): [A-Z_]+/);
    expect(r.err).not.toContain(LOG_SECRET);
  });

  it("reports a missing file", async () => {
    const r = await h.plog(["conn", "add", "dev", "--from-file", "nope.yaml"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/can't read the connection file .*nope\.yaml \(no such file\)/);
  });
});

describe("conn list and show", () => {
  it("lists nothing in a new folder", async () => {
    const r = await h.plog(["conn", "list"]);
    expect(r.code).toBe(0);
    expect(r.json).toEqual({ command: "conn list", home: h.home, profiles: [] });
  });

  it("lists profiles by name, with what each can do and what's missing", async () => {
    await h.plog(["conn", "add", "prod", "--platform", PLATFORM, "--log-api-key", LOG_KEY_ID], {
      env: { PLOG_PROD_LOG_API_SECRET: LOG_SECRET },
    });
    await h.plog(
      addDev(...LOG, "--sa-id", SA_ID, "--sa-jwk-file", keyFile(), "--description", "d"),
    );
    const r = await h.plog(["conn", "list"]);
    expect(r.json.profiles).toEqual([
      {
        name: "dev",
        platform: PLATFORM,
        description: "d",
        log_key: true,
        service_account: true,
        missing: [],
      },
      {
        name: "prod",
        platform: PLATFORM,
        description: null,
        log_key: false,
        service_account: false,
        missing: ["PLOG_PROD_LOG_API_SECRET"],
      },
    ]);
    const v = await h.plog(["conn", "list", "-v"], { env: { PLOG_PROD_LOG_API_SECRET: "x" } });
    expect(v.err).toContain(`home: ${h.home} (from PLOG_HOME)`);
    expect(v.err).toContain(
      "dev: log API secret from the profile file; service-account key from the profile file",
    );
    expect(v.err).toContain(
      "prod: log API secret from PLOG_PROD_LOG_API_SECRET; no service account",
    );
    expect(v.json.profiles[1].log_key).toBe(true);
  });

  it("shows a profile without its secrets, and where they come from", async () => {
    await h.plog(addDev(...LOG, "--sa-id", SA_ID, "--sa-jwk-file", keyFile()));
    const r = await h.plog(["conn", "show", "dev"]);
    expect(r.code).toBe(0);
    expect(r.json).toEqual({
      command: "conn show",
      conn: "dev",
      platform: PLATFORM,
      description: null,
      log_key: {
        id: LOG_KEY_ID,
        secret_from: "file",
        variable: "PLOG_DEV_LOG_API_SECRET",
        problem: null,
      },
      service_account: {
        id: SA_ID,
        key_from: "file",
        variable: "PLOG_DEV_SA_JWK",
        key_id: "test-kid-1",
        problem: null,
      },
      file: join(h.home, "connections.json"),
    });
    const env = await h.plog(["conn", "show", "dev"], {
      env: { PLOG_DEV_LOG_API_SECRET: "x", PLOG_DEV_SA_JWK: "{oops" },
    });
    expect(env.json.log_key.secret_from).toBe("PLOG_DEV_LOG_API_SECRET");
    expect(env.json.service_account).toMatchObject({
      key_from: "PLOG_DEV_SA_JWK",
      key_id: null,
      // Bun's runtime doesn't say where.
      problem: expect.stringMatching(/^PLOG_DEV_SA_JWK isn't valid JSON( \(at character 1\))?$/),
    });
  });

  it("suggests the closest name for an unknown profile", async () => {
    await h.plog(addDev(...LOG));
    const r = await h.plog(["conn", "show", "dve"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/no profile 'dve' \(did you mean dev\?\)/);
    expect(r.err).toMatch(/try: {2}plog conn show dev/);
  });

  it("says how to add the first profile when there are none", async () => {
    const r = await h.plog(["conn", "show", "dev"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/There are no profiles in .*connections\.json yet/);
    expect(r.err).toMatch(/try: {2}plog conn add dev --platform/);
  });

  it("refuses a damaged profile file without quoting it (exit 1)", async () => {
    writeFileSync(
      join(h.home, "connections.json"),
      `{"version": 1, "profiles": {"dev": ${LOG_SECRET}`,
    );
    const r = await h.plog(["conn", "list"]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/connections\.json isn't valid JSON/);
    expect(r.err).not.toContain(LOG_SECRET);
  });

  it("refuses a file from a newer plog", async () => {
    writeFileSync(join(h.home, "connections.json"), `{"version": 2, "profiles": {}}`);
    const r = await h.plog(["conn", "list"]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/written by a newer plog \(format 2\)/);
  });

  it.skipIf(!posix)("warns when other users can read the profile file", async () => {
    await h.plog(addDev(...LOG));
    chmodSync(join(h.home, "connections.json"), 0o644);
    const r = await h.plog(["conn", "list"]);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/warning: .*connections\.json can be read by other users.*chmod 600/);
  });

  it("uses --home over PLOG_HOME", async () => {
    await h.plog(["conn", "add", "dev", "--home", "other", "--platform", PLATFORM, ...LOG]);
    expect(h.stored()).toBeUndefined();
    const r = await h.plog(["conn", "list", "--home", "other"]);
    expect(r.json.home).toBe(join(h.home, "other"));
    expect(r.json.profiles).toHaveLength(1);
  });
});

describe("conn validate", () => {
  it("checks every credential and refreshes the source cache", async () => {
    await h.plog(addDev(...LOG, "--sa-id", SA_ID, "--sa-jwk-file", keyFile(), "--no-validate"));
    const r = await h.plog(["conn", "validate", "dev"]);
    expect(r.code).toBe(0);
    expect(r.json).toEqual({
      command: "conn validate",
      conn: "dev",
      ok: true,
      platform: PLATFORM,
      log_key: { status: "ok", sources: SOURCES },
      service_account: { status: "ok", scope: "fr:am:* fr:idm:*", expires_in: 899 },
    });
    expect(existsSync(join(h.home, "cache", "sources-dev.json"))).toBe(true);
  });

  it("tries a rotated secret given by variable (exit 3 if refused)", async () => {
    await h.plog(addDev(...LOG));
    const r = await h.plog(["conn", "validate", "dev"], {
      env: { PLOG_DEV_LOG_API_SECRET: "rotated" },
    });
    expect(r.code).toBe(3);
    expect(r.json.ok).toBe(false);
    expect(r.json.log_key.status).toBe("refused");
    // Not "try: plog conn validate dev", the command just run: where the secret came from instead.
    expect(r.err).toMatch(/Log API keys\)\. The secret came from PLOG_DEV_LOG_API_SECRET\./);
    expect(r.err).toMatch(/try: {2}PLOG_DEV_LOG_API_SECRET=<secret> plog conn validate dev\n$/);
  });

  it("says a refused secret came from the profile, and how to replace it", async () => {
    await h.plog(addDev("--log-api-key", LOG_KEY_ID, "--log-api-secret", "old", "--no-validate"));
    const r = await h.plog(["conn", "validate", "dev"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("The secret came from profile dev.");
    expect(r.err).toContain(
      [
        "  try:  PLOG_DEV_LOG_API_SECRET=<secret> plog conn validate dev",
        "        plog conn delete dev --force",
        `        plog conn add dev --platform ${PLATFORM} --log-api-key ${LOG_KEY_ID} --log-api-secret <secret>`,
      ].join("\n"),
    );
    expect(r.err).not.toMatch(/try: {2}plog conn validate dev/);
  });

  it("says a refused service-account key came from the profile", async () => {
    await h.plog(addDev("--sa-id", SA_ID, "--sa-jwk-file", keyFile(OTHER_JWK), "--no-validate"));
    const r = await h.plog(["conn", "validate", "dev"]);
    expect(r.code).toBe(3);
    expect(r.json.service_account.status).toBe("refused");
    expect(r.err).toMatch(
      /clock is off \(the signed assertion carries the time\)\. The key came from profile dev\./,
    );
    expect(r.err).toContain('try:  PLOG_DEV_SA_JWK="$(cat ./sa-key.json)" plog conn validate dev');
    expect(r.err).toContain(
      `plog conn add dev --platform ${PLATFORM} --sa-id ${SA_ID} --sa-jwk-file ./sa-key.json`,
    );
  });

  it("reports a missing secret as incomplete and still checks the other credential", async () => {
    await h.plog(
      addDev("--log-api-key", LOG_KEY_ID, "--sa-id", SA_ID, "--sa-jwk-file", keyFile()),
      {
        env: { PLOG_DEV_LOG_API_SECRET: LOG_SECRET },
      },
    );
    const r = await h.plog(["conn", "validate", "dev"]);
    expect(r.code).toBe(2);
    expect(r.json.log_key).toMatchObject({ status: "incomplete" });
    expect(r.json.log_key.error).toMatch(/PLOG_DEV_LOG_API_SECRET isn't set/);
    expect(r.json.service_account.status).toBe("ok");
  });

  it("exits 4 when the tenant can't be reached", async () => {
    await h.plog(addDev(...LOG));
    const tenant = fakeTenant({
      failures: [{ path: "/monitoring/logs/sources", network: "ECONNRESET", times: 9 }],
    });
    const r = await h.plog(["conn", "validate", "dev"], { tenant });
    expect(r.code).toBe(4);
    expect(r.json.log_key.status).toBe("failed");
    expect(r.err).toMatch(/ECONNRESET/);
  });

  it("prints each request with -v, never a header", async () => {
    await h.plog(addDev(...LOG));
    const r = await h.plog(["conn", "validate", "dev", "-v"]);
    expect(r.err).toMatch(
      /GET https:\/\/tenant\.example\.com\/monitoring\/logs\/sources\n {2}200 in \d+ ms/,
    );
    expect(r.err).toContain("log API secret from the profile file");
    expect(r.err).not.toContain(LOG_SECRET);
  });
});

describe("conn delete", () => {
  it("deletes with --force, and the source cache with it", async () => {
    await h.plog(addDev(...LOG));
    const r = await h.plog(["conn", "delete", "dev", "--force"]);
    expect(r.code).toBe(0);
    expect(r.json).toEqual({
      command: "conn delete",
      conn: "dev",
      deleted: true,
      file: join(h.home, "connections.json"),
    });
    expect(h.stored()?.profiles).toEqual({});
    expect(existsSync(join(h.home, "cache", "sources-dev.json"))).toBe(false);
  });

  it("refuses to ask when stdin isn't a terminal", async () => {
    await h.plog(addDev(...LOG));
    const r = await h.plog(["conn", "delete", "dev"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/stdin isn't a terminal[\s\S]*try: {2}plog conn delete dev --force/);
    expect(r.io.asked).toEqual([]);
    expect(h.stored()?.profiles.dev).toBeDefined();
  });

  it("asks on a terminal: yes deletes", async () => {
    await h.plog(addDev(...LOG));
    const r = await h.plog(["conn", "delete", "dev"], {
      io: { stdinIsTTY: true, ask: async () => "y" },
    });
    expect(r.code).toBe(0);
    expect(h.stored()?.profiles).toEqual({});
  });

  it("asks on a terminal: anything else keeps it (exit 1)", async () => {
    await h.plog(addDev(...LOG));
    const r = await h.plog(["conn", "delete", "dev"], { io: { stdinIsTTY: true } });
    expect(r.code).toBe(1);
    expect(r.io.asked).toEqual([`Delete profile dev (${PLATFORM})? [y/N] `]);
    expect(r.json.deleted).toBe(false);
    expect(h.stored()?.profiles.dev).toBeDefined();
  });

  it("refuses an unknown profile", async () => {
    const r = await h.plog(["conn", "delete", "dev", "--force"]);
    expect(r.code).toBe(2);
  });
});
