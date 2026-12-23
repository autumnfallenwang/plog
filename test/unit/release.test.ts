import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { changelogPart, checkRelease, npmTag, releaseNotes, SYSTEMS } from "../../scripts/release";
import { VERSION } from "../../src/version";

const REPO = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(REPO, path), "utf8");

const LOG = `# Changelog

## 0.2.0 (not released yet)

- New.

## 0.1.0 (2026-12-23)

- First.
- Second.
`;

describe("what may be released (ADR 0030)", () => {
  it("finds a version's part of the changelog; a pre-release shares its release's", () => {
    expect(changelogPart(LOG, "0.1.0")).toEqual({
      head: "0.1.0 (2026-12-23)",
      body: "- First.\n- Second.",
    });
    expect(changelogPart(LOG, "0.2.0-rc.1").body).toBe("- New.");
    expect(() => changelogPart(LOG, "0.3.0")).toThrow(/no section "## 0.3.0"/);
  });

  it("lets a version out only when tag, version and changelog agree", () => {
    expect(() => checkRelease("0.1.0", LOG, "v0.1.0")).not.toThrow();
    expect(() => checkRelease("0.2.0-rc.1", LOG, "v0.2.0-rc.1")).not.toThrow();
    expect(() => checkRelease("0.1.0", LOG, "v0.1.1")).toThrow(/it should be v0.1.0/);
    expect(() => checkRelease("0.2.0", LOG, "v0.2.0")).toThrow(/needs the date/);
    expect(() => checkRelease("0.2.0-dev", LOG, "v0.2.0-dev")).toThrow(/no version to release/);
    // Without a tag it's a rehearsal.
    expect(() => checkRelease("0.2.0-dev", LOG)).not.toThrow();
  });

  it("never moves npm's latest to a pre-release", () => {
    expect(npmTag("0.1.0")).toBe("latest");
    expect(npmTag("0.1.0-rc.1")).toBe("next");
  });

  it("starts the release page with commands that install this very version", () => {
    const test = releaseNotes("0.2.0-rc.1", LOG);
    expect(test).toMatch(/^A test version of 0\.2\.0\./);
    expect(test).toContain("npm i -g @autumnfallenwang/plog@0.2.0-rc.1\n");
    expect(test).toContain("releases/download/v0.2.0-rc.1/install.sh | sh");
    expect(test).toContain("releases/download/v0.2.0-rc.1/install.ps1 | iex");
    expect(test.trimEnd()).toMatch(/- New\.$/);
    expect(releaseNotes("0.1.0", LOG)).not.toContain("test version");
  });

  it("the changelog knows the version we are at", () => {
    expect(() => checkRelease(VERSION, read("CHANGELOG.md"))).not.toThrow();
  });
});

describe("release.yml", () => {
  const flow = parse(read(".github/workflows/release.yml"));

  it("publishes only from a version tag, after every other job, and with a person's OK", () => {
    const { publish, ...others } = flow.jobs;
    expect(publish.environment).toBe("release");
    expect(publish.if).toContain("github.event_name == 'push'");
    expect(publish.needs).toEqual(["check", "test", "try"]);
    expect(flow.permissions).toEqual({ contents: "read" });
    for (const job of Object.values(others)) expect(job).not.toHaveProperty("permissions");
  });

  it("runs no code of ours or of others where it may publish", () => {
    for (const step of flow.jobs.publish.steps) {
      if (step.uses) expect(step.uses).toMatch(/^actions\/(setup-node|download-artifact)@/);
      else expect(step.run).not.toMatch(/pnpm|npm (ci|install|i) |node |tsx/);
    }
  });

  it("pins actions that aren't GitHub's to a commit", () => {
    const uses = [...read(".github/workflows/release.yml").matchAll(/uses: (\S+)/g)].map(
      (m) => m[1],
    );
    for (const u of uses.filter((x) => !/^(actions\/|\.\/)/.test(x as string))) {
      expect(u).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it("tries the files on each system a program is made for", () => {
    const tried = flow.jobs.try.strategy.matrix.include.map((m: { os: string }) => m.os);
    expect(tried).toHaveLength(Object.keys(SYSTEMS).length);
  });
});

describe("the install scripts", () => {
  it.each(["install.sh", "install.ps1"])("%s: one version, our release page, checked", (name) => {
    const text = read(`scripts/install/${name}`);
    expect(text).toContain("@VERSION@");
    expect(text).toContain("https://github.com/autumnfallenwang/plog/releases/download/v$version");
    expect(text).toContain("SHA256SUMS");
  });

  it("Bun's version is pinned", () => {
    expect(existsSync(join(REPO, ".bun-version"))).toBe(true);
    expect(read(".bun-version")).toMatch(/^\d+\.\d+\.\d+\n$/);
  });
});
