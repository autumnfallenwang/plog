import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizePlatform } from "../../src/commands/conn-actions";
import { span } from "../../src/commands/token-actions";
import { missingScopes } from "../../src/core/auth";
import {
  checkName,
  envName,
  findProfile,
  type Home,
  secretVariable,
  writeProfiles,
} from "../../src/core/config";
import { needLogKey } from "../../src/core/credentials";
import { UsageError } from "../../src/core/exit";
import { expandPath } from "../../src/core/home";
import { claimTime, decodeJwt, jwkProblem, signRs256 } from "../../src/core/jwt";
import { closest } from "../../src/core/suggest";
import { memoryIo } from "../helpers";

describe("profile names and secret variables (ADR 0019)", () => {
  it("maps a name to its variables", () => {
    expect(envName("my-dev")).toBe("MY_DEV");
    expect(secretVariable("my-dev", "LOG_API_SECRET")).toBe("PLOG_MY_DEV_LOG_API_SECRET");
    expect(secretVariable("prod2", "SA_JWK")).toBe("PLOG_PROD2_SA_JWK");
  });

  it("accepts letters, digits, - and _, and suggests a fixed name", () => {
    for (const ok of ["dev", "my-dev", "a_b", "Prod2", "x".repeat(64)]) {
      expect(() => checkName(ok)).not.toThrow();
    }
    const e = (() => {
      try {
        checkName("dev.1");
      } catch (x) {
        return x as UsageError;
      }
    })();
    expect(e).toBeInstanceOf(UsageError);
    expect(e?.tries).toEqual(["plog conn add dev-1 …"]);
    for (const bad of ["-dev", "_dev", "", "x".repeat(65), "dév"]) {
      expect(() => checkName(bad)).toThrow(UsageError);
    }
  });

  it("doesn't take an object's built-in keys for profiles", () => {
    const home = { file: "/h/connections.json" } as Home;
    for (const name of ["constructor", "toString", "__proto__"]) {
      expect(() => findProfile({}, name, home, "plog conn show")).toThrow(UsageError);
    }
  });
});

describe("needLogKey (for search and tail, M4)", () => {
  const platform = "https://tenant.example.com";
  const io = memoryIo();
  const fail = (f: () => unknown) => {
    try {
      f();
    } catch (e) {
      return e as UsageError;
    }
    throw new Error("expected a usage error");
  };

  it("returns the key, the variable winning over the file", () => {
    const fileSecret = "file-secret";
    const p = { platform, log_api_key: "k", log_api_secret: fileSecret };
    expect(needLogKey("dev", p, io, "plog search")).toEqual({ id: "k", secret: fileSecret });
    const env = memoryIo({ PLOG_DEV_LOG_API_SECRET: "var-secret" });
    expect(needLogKey("dev", p, env, "plog search").secret).toBe("var-secret");
  });

  it("says how to add a missing key, and which variable a missing secret needs", () => {
    const noKey = fail(() => needLogKey("dev", { platform, sa_id: "sa" }, io, "plog search"));
    expect(noKey.message).toBe("profile dev has no log API key.");
    expect(noKey.tries[1]).toBe(
      `plog conn add dev --platform ${platform} --sa-id sa --sa-jwk-file ./sa-key.json --log-api-key <key-id> --log-api-secret <secret>`,
    );
    const noSecret = fail(() =>
      needLogKey("my-dev", { platform, log_api_key: "k" }, io, "plog search"),
    );
    expect(noSecret.why).toMatch(/PLOG_MY_DEV_LOG_API_SECRET isn't set/);
  });
});

describe("paths", () => {
  const io = { homedir: "/home/u", cwd: "/work" };
  it("expands ~ and makes relative paths absolute", () => {
    expect(expandPath("~", io)).toBe("/home/u");
    expect(expandPath("~/.plog", io)).toBe(join("/home/u", ".plog"));
    expect(expandPath("ci-home", io)).toBe(resolve("/work", "ci-home"));
    expect(expandPath("/abs/dir", io)).toBe("/abs/dir");
  });
});

describe("writing profiles", () => {
  it("writes the whole file sorted by name, leaving no temporary file behind", () => {
    const dir = mkdtempSync(join(tmpdir(), "plog-unit-"));
    try {
      const home = { dir, file: join(dir, "connections.json") } as Home;
      writeProfiles(home, { prod: { platform: "https://b" }, dev: { platform: "https://a" } });
      const text = readFileSync(home.file, "utf8");
      expect(Object.keys(JSON.parse(text).profiles)).toEqual(["dev", "prod"]);
      expect(text.endsWith("}\n")).toBe(true);
      expect(readdirSync(dir)).toEqual(["connections.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("platform URLs", () => {
  it("keeps the origin and refuses anything else", () => {
    expect(normalizePlatform(" https://tenant.example.com// ", "dev")).toBe(
      "https://tenant.example.com",
    );
    expect(() => normalizePlatform("https://user:pw@example.com", "dev")).toThrow(
      /user name or password/,
    );
    expect(() => normalizePlatform("https://tenant.example.com/?x=1", "dev")).toThrow(
      /without a path/,
    );
  });
});

describe("JWTs", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = privateKey.export({ format: "jwk" }) as Record<string, unknown>;

  it("signs an RS256 assertion the public key verifies", async () => {
    const token = await signRs256({ iss: "a", exp: 1 }, { ...jwk, alg: "RS256", use: "sig" });
    const [h, c, s] = token.split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({
      alg: "RS256",
      typ: "JWT",
    });
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toEqual({ iss: "a", exp: 1 });
    expect(verify("sha256", Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, "base64url"))).toBe(
      true,
    );
    expect(decodeJwt(`  Bearer ${token}\n`)).toMatchObject({
      ok: true,
      jwt: { claims: { iss: "a" } },
    });
  });

  it("says what's wrong with a key that can't sign", () => {
    expect(jwkProblem(jwk)).toBeUndefined();
    expect(jwkProblem("text")).toBe("isn't a JSON object");
    expect(jwkProblem({ kty: "oct", k: "x" })).toBe("is a oct, not an RSA key");
    expect(jwkProblem({ ...jwk, d: undefined })).toMatch(/public key/);
    expect(jwkProblem({ kty: "RSA", d: "x" })).toMatch(/has no "n"/);
  });

  it("turns NumericDate claims into UTC times", () => {
    expect(claimTime({ exp: 1798135200 }, "exp")).toBe("2026-12-24T18:00:00Z");
    expect(claimTime({ exp: "soon" }, "exp")).toBeNull();
    expect(claimTime({}, "iat")).toBeNull();
  });
});

describe("small helpers", () => {
  it("names scopes asked for but not granted", () => {
    expect(missingScopes("fr:am:* fr:idm:*", "fr:am:*")).toEqual(["fr:idm:*"]);
    expect(missingScopes("fr:am:*", "fr:am:* fr:idm:*")).toEqual([]);
    expect(missingScopes("fr:am:*", null)).toEqual([]);
  });

  it("writes spans in words", () => {
    expect([45, 600, 3 * 3600, 3 * 3600 + 300, 5 * 86400].map(span)).toEqual([
      "45 s",
      "10 min",
      "3 h",
      "3 h 5 min",
      "5 days",
    ]);
  });

  it("suggests through a swap of two letters", () => {
    expect(closest("dve", ["dev", "prod"])).toBe("dev");
    expect(closest("serach", ["search", "tail"])).toBe("search");
    expect(closest("xyz", ["dev"])).toBeUndefined();
  });
});
