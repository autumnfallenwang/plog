import { describe, expect, it } from "vitest";
import { allCommands, tree } from "../../src/commands/index";
import { topics } from "../../src/help/topics";
import { normalize, run } from "../helpers";

/**
 * Snapshots of every help screen (development.md "Tests" 2): the command surface is what agents
 * depend on, so any change to it shows up in review. Update with `pnpm test -u`.
 */
const snap = (name: string) => `./help-snapshots/${name}`;
const file = (path: readonly string[]) => path.join("_");

describe("plog --help", () => {
  it("prints the root help, also with no arguments", async () => {
    const r = await run(["--help"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    await expect(normalize(r.out)).toMatchFileSnapshot(snap("root.txt"));
    expect((await run([])).out).toBe(r.out);
    expect((await run(["help"])).out).toBe(r.out);
  });

  it("prints the whole spec as JSON", async () => {
    const r = await run(["--help", "--json"]);
    expect(r.code).toBe(0);
    const json = JSON.parse(r.out);
    expect(json.commands).toHaveLength(allCommands().length);
    await expect(normalize(r.out)).toMatchFileSnapshot(snap("root.json"));
  });

  it("shows where the home folder comes from", async () => {
    expect((await run(["--help"], { PLOG_HOME: "" })).out).toMatch(/Home: ~\/\.plog \(default\)/);
    expect((await run(["--help", "--home", "./h"])).out).toMatch(/Home: \.\/h \(from --home\)/);
    expect((await run(["--help"])).out).toMatch(/\(from PLOG_HOME\)/);
  });
});

describe.each(allCommands().map((c) => [c.path.join(" "), c] as const))("plog %s", (_, spec) => {
  it.each([
    ["-h", "h1"],
    ["-hh", "h2"],
    ["-hhh", "h3"],
  ])("%s", async (flag, level) => {
    const r = await run([...spec.path, flag]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    await expect(normalize(r.out)).toMatchFileSnapshot(snap(`${file(spec.path)}.${level}.txt`));
  });

  it("gives the same help through plog help and the long flags", async () => {
    const short = (await run([...spec.path, "-hh"])).out;
    expect((await run([...spec.path, "--help-more"])).out).toBe(short);
    if (spec.path[0] !== "help") {
      expect((await run(["help", ...spec.path, "-hh"])).out).toBe(short);
    }
  });

  it("--help --json matches the spec", async () => {
    const r = await run([...spec.path, "--help", "--json"]);
    const json = JSON.parse(r.out);
    expect(json.command).toBe(`plog ${spec.path.join(" ")}`);
    expect(json.options).toHaveLength(spec.options.length);
    expect(json.examples).toHaveLength(spec.examples.length);
    expect(json.sharedOptions.length).toBeGreaterThan(0);
  });
});

describe("groups", () => {
  it.each(tree.filter((n) => n.kind === "group").map((g) => [g.path.join(" "), g] as const))(
    "plog %s",
    async (_, group) => {
      const r = await run([...group.path]);
      expect(r.code).toBe(0);
      await expect(r.out).toMatchFileSnapshot(snap(`${file(group.path)}.group.txt`));
      expect((await run([...group.path, "-h"])).out).toBe(r.out);
    },
  );
});

describe("plog help <topic>", () => {
  it.each(topics.map((t) => [t.name]))("%s", async (name) => {
    const r = await run(["help", name]);
    expect(r.code).toBe(0);
    await expect(r.out).toMatchFileSnapshot(snap(`topic.${name}.txt`));
    const json = JSON.parse((await run(["help", name, "--help", "--json"])).out);
    expect(json.topic).toBe(name);
  });
});
