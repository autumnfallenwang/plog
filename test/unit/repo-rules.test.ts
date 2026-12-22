import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { findSensitive } from "../../src/core/sensitive";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const pkg = JSON.parse(read("package.json"));

describe("first-hand only (ADR 0004)", () => {
  it("has no @rockcarver package in package.json or the lockfile", () => {
    expect(read("package.json")).not.toMatch(/@rockcarver\//);
    expect(read("pnpm-lock.yaml")).not.toMatch(/@rockcarver\//);
  });
});

describe("package.json", () => {
  it("is the scoped package that installs the plog command (ADR 0017)", () => {
    expect(pkg.name).toBe("@autumnfallenwang/plog");
    expect(pkg.bin).toEqual({ plog: "dist/cli.js" });
    expect(pkg.type).toBe("module");
  });

  it("ships only a whitelist of files", () => {
    expect(pkg.files).toEqual(["dist", "skills", "README.md", "CHANGELOG.md", "LICENSE"]);
  });

  it("pins pnpm and states the Node floor", () => {
    expect(pkg.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
    expect(pkg.engines.node).toBe(">=22.12");
  });

  it("keeps runtime dependencies few and pure JavaScript (single binaries stay simple, ADR 0002)", () => {
    // Each one on purpose: commander parses options; yaml reads pctl's connection files (M3).
    const names = Object.keys(pkg.dependencies ?? {}).sort();
    expect(names).toEqual(["commander", "yaml"]);
    for (const name of names) {
      const dep = JSON.parse(read(join("node_modules", name, "package.json")));
      expect(dep.dependencies ?? {}, `${name} pulls in more packages`).toEqual({});
      expect(dep.gypfile, `${name} builds native code`).toBeUndefined();
      const hooks = Object.keys(dep.scripts ?? {}).filter((s) => /^(pre|post)?install$/.test(s));
      expect(hooks, `${name} runs install scripts`).toEqual([]);
    }
  });
});

describe("no real tenant data in the repo (SECURITY.md)", () => {
  const skip = new Set([
    "node_modules",
    ".git",
    "dist",
    "coverage",
    "plog-out",
    "private",
    "release",
  ]);
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (skip.has(name)) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|md|json|ya?ml|txt|jsonl)$/.test(name) && name !== "pnpm-lock.yaml") {
        files.push(path);
      }
    }
  };
  walk(root);

  it("scans a meaningful set of files", () => {
    expect(files.length).toBeGreaterThan(40);
  });

  it("finds no tenant hosts, emails, tokens, keys or secrets", () => {
    const findings = files.flatMap((f) =>
      findSensitive(readFileSync(f, "utf8")).map(
        (x) => `${relative(root, f)}:${x.line}: ${x.kind} (${x.excerpt})`,
      ),
    );
    expect(findings).toEqual([]);
  });
});
