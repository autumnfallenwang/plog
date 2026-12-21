import { describe, expect, it } from "vitest";
import { findSensitive } from "../../src/core/sensitive";

// Samples are assembled at run time, so this file itself passes the no-secrets check.
const join = (...parts: string[]) => parts.join("");
const host = join("openam-acme", "-dev.id.", "forgerock.io");
const email = join("jane.doe", "@", "acme-corp.com");
const jwt = join("eyJ", "hbGciOiJSUzI1NiJ9", ".", "eyJ", "zdWIiOiJ1c2VyMSJ9", ".", "c2lnbmF0dXJl");
const pem = join("-----BEGIN ", "RSA PRIVATE KEY", "-----");
const jwkD = join('"d"', ': "', "a".repeat(32), '"');
const bearer = join("Authorization: Bearer ", "abcdefghijklmnopqrstuvwxyz012345");
const secret = join("log_api_secret", ": '", "s3cr3t-value-123", "'");

describe("findSensitive", () => {
  it.each([
    ["tenant host", `url: https://${host}/am`],
    ["email", `by ${email}`],
    ["JWT", `token ${jwt}`],
    ["private key", pem],
    ["JWK private key", `{${jwkD}}`],
    ["bearer token", bearer],
    ["secret value", secret],
  ])("finds a %s", (kind, text) => {
    expect(findSensitive(text).map((f) => f.kind)).toContain(kind);
  });

  it.each([
    "https://openam-<tenant>.id.forgerock.io",
    "--log-api-secret <secret>",
    "noreply@anthropic.com",
    "https://docs.pingidentity.com/pingoneaic/tenants/audit-debug-logs-pull.html",
    "@types/node and @biomejs/biome",
    'log_api_secret: "<secret>"',
    "Authorization: Bearer <token>",
  ])("leaves placeholders and documentation alone: %s", (text) => {
    expect(findSensitive(text)).toEqual([]);
  });

  it("reports the line and never the whole secret", () => {
    const [f] = findSensitive(`one\ntwo ${jwt}`);
    expect(f?.line).toBe(2);
    expect(f?.excerpt.length).toBeLessThan(jwt.length);
  });
});
