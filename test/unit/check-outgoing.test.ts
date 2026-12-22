import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadWords, profileRules, type Rule, scanLog } from "../../scripts/check-outgoing";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "plog-outgoing-"));
  dirs.push(d);
  return d;
};

/** A `git log -p --format=fuller` with one commit adding one file. */
function log(message: string, path: string, lines: string[]): string {
  return [
    "commit 1234567890abcdef1234567890abcdef12345678",
    "Author:     Someone <someone@example.org>",
    "AuthorDate: Mon Dec 21 18:00:00 2026 +0000",
    "Commit:     Someone <someone@example.org>",
    "CommitDate: Mon Dec 21 18:00:00 2026 +0000",
    "",
    ...message.split("\n").map((l) => `    ${l}`),
    "",
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
  ].join("\n");
}

// Fake values that look real, put together at run time so the repo's own no-secrets scan
// doesn't see a tenant host, an email or a secret in this file.
const FAKE_HOST = ["openam-acme-sandbox", "id", "forgerock", "io"].join(".");
const FAKE_PROD = ["openam-acme-prod", "id", "forgerock", "io"].join(".");
const FAKE_EMAIL = ["pat", "realcompany.com"].join("@");
const FAKE_SECRET = ["the", "secret", "value"].join("-");

const words: Rule[] = [{ kind: "a word from private/sensitive-words.txt", needle: "acmecorp" }];

describe("check-outgoing", () => {
  it("passes a clean commit", () => {
    expect(
      scanLog(
        log("Add search", "src/a.ts", ["const x = 1;", "// see openam-<tenant>.id.forgerock.io"]),
        words,
      ),
    ).toEqual([]);
  });

  it("finds a private word in an added line, case ignored, with the place but not the value", () => {
    const problems = scanLog(
      log("Add search", "src/a.ts", ["ok", "// tested on AcmeCorp's sandbox"]),
      words,
    );
    expect(problems).toEqual([
      { where: "1234567 src/a.ts:2", kind: "a word from private/sensitive-words.txt" },
    ]);
  });

  it("checks commit messages and added paths too", () => {
    const problems = scanLog(log("Fix acmecorp timeouts", "docs/acmecorp-notes.md", ["x"]), words);
    expect(problems.map((p) => p.where)).toEqual([
      "1234567 (commit message)",
      "1234567 docs/acmecorp-notes.md (the path)",
    ]);
  });

  it("applies the generic patterns, but not to the author lines", () => {
    const problems = scanLog(log("x", "a.md", [`contact ${FAKE_EMAIL}`]), []);
    expect(problems).toEqual([{ where: "1234567 a.md:1", kind: "email" }]);
  });

  it("ignores removed lines (taking a secret out is fine)", () => {
    const text = `${log("x", "a.md", ["fine"])}\n-// acmecorp`;
    expect(scanLog(text, words)).toEqual([]);
  });

  it("reads the private word list, skipping comments and short words", () => {
    const d = temp();
    writeFileSync(join(d, "w.txt"), "# names\nAcmeCorp\nab\n  widgets.example # inline comment\n");
    expect(loadWords(join(d, "w.txt")).map((r) => r.needle)).toEqual([
      "acmecorp",
      "widgets.example",
    ]);
    expect(loadWords(join(d, "missing.txt"))).toEqual([]);
  });

  it("turns this machine's pctl and plog profiles into values to refuse", () => {
    const home = temp();
    mkdirSync(join(home, ".pctl"));
    writeFileSync(
      join(home, ".pctl", "connections.json"),
      JSON.stringify({
        dev: {
          platform_url: `https://${FAKE_HOST}`,
          log_api_key: "key-id-123456",
          log_api_secret: FAKE_SECRET,
          service_account_id: "sa-id-7890",
          service_account_jwk: JSON.stringify({ d: "private-d-part", n: "modulus-part-n" }),
          description: "dev = acme sandbox (sso.dev.acme.example)",
        },
      }),
    );
    const plogHome = join(home, "plog");
    mkdirSync(plogHome);
    writeFileSync(
      join(plogHome, "connections.json"),
      JSON.stringify({
        version: 1,
        profiles: {
          prod: {
            platform: `https://${FAKE_PROD}`,
            log_api_key: "prod-key-id",
          },
        },
      }),
    );
    const rules = profileRules({ PLOG_HOME: plogHome }, home);
    const needles = rules.map((r) => r.needle);
    for (const v of [
      FAKE_HOST,
      "acme-sandbox",
      "key-id-123456",
      FAKE_SECRET,
      "sa-id-7890",
      "private-d-part",
      "sso.dev.acme.example",
      "acme-prod",
      "prod-key-id",
    ]) {
      expect(needles).toContain(v);
    }
    const problems = scanLog(log("x", "a.md", ["the tenant acme-sandbox"]), rules);
    expect(problems).toEqual([{ where: "1234567 a.md:1", kind: "a tenant name from ~/.pctl" }]);
  });
});
