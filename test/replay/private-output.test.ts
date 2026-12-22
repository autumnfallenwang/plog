import { chmodSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ago, amCore, amMessage, series, treeLogin } from "../fixtures/logs";
import { fakeTenant, LOG_KEY_ID, LOG_SECRET, PLATFORM } from "../fixtures/tenant";
import { useHarness } from "./harness";

const h = useHarness();
beforeEach(async () => {
  const argv = ["conn", "add", "dev", "--platform", PLATFORM, "--log-api-key", LOG_KEY_ID];
  await h.plog([...argv, "--log-api-secret", LOG_SECRET]);
});

const tenant = () =>
  fakeTenant({
    events: [
      treeLogin(ago(20), "SUCCESSFUL"),
      amMessage(ago(15), "Widget broke", { txid: "tx-00000001" }),
      ...series(3, (t) => amCore(t, "INFO")),
    ],
  });
const mode = (path: string) => (statSync(join(h.home, path)).mode & 0o777).toString(8);
/** Every file under a folder, with its path from the temporary folder. */
const filesIn = (dir: string): string[] =>
  readdirSync(join(h.home, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(h.home.length + 1));

/** A clock that moves when the command sleeps, for the commands that wait. */
function clock() {
  let t = Date.parse(ago(0));
  return {
    now: () => new Date(t),
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}

const RUNS: string[][] = [
  ["search", "dev", "-c", "am-core", "--since", "1h", "--split-noise"],
  ["tail", "dev", "-c", "am-core", "--duration", "10s"],
  ["watch", "dev", "-c", "am-core", "--duration", "10s"],
  ["mark", "start"],
  ["stats", "dev", "-c", "am-core", "--since", "1h"],
  ["patterns", "dev", "-c", "am-core", "--since", "1h"],
  ["trace", "dev", "tx-00000001", "--since", "1h"],
  ["changes", "dev", "--since", "1h"],
  ["incident", "dev", "--since", "1h"],
];

describe("output files (ADR 0028)", () => {
  for (const argv of RUNS) {
    it(`${argv[0]}: only the owner can read its files, and git ignores them`, async () => {
      const r = await h.plog(argv, { tenant: tenant(), io: clock() });
      expect(r.code, r.err).toBe(0);
      const files = filesIn("plog-out").filter((f) => !f.endsWith(".gitignore"));
      expect(files.length).toBeGreaterThan(0);
      if (process.platform !== "win32") {
        expect(files.map((f) => [f, mode(f)])).toEqual(files.map((f) => [f, "600"]));
      }
      expect(readFileSync(join(h.home, "plog-out/.gitignore"), "utf8")).toBe("*\n");
    });
  }

  it.skipIf(process.platform === "win32")(
    "feed's files and folder keep the system's permissions, for a shipper",
    async () => {
      const before = process.umask(0o022);
      try {
        const argv = ["feed", "dev", "-c", "am-core", "--from", ago(60), "--duration", "2m"];
        const r = await h.plog(argv, { tenant: tenant(), io: clock() });
        expect(r.code, r.err).toBe(0);
        const events = filesIn("plog-out/dev-feed").filter((f) => f.endsWith(".jsonl"));
        expect(events.map(mode)).toEqual(["644"]);
        expect([mode("plog-out"), mode("plog-out/dev-feed")]).toEqual(["755", "755"]);
        expect(existsSync(join(h.home, "plog-out/.gitignore"))).toBe(true);
      } finally {
        process.umask(before);
      }
    },
  );

  it("changes nothing that exists: a .gitignore of the user's, or a file's permissions", async () => {
    h.write("plog-out/.gitignore", "# kept in git on purpose\n");
    const path = h.write("mine/events.jsonl", "old\n");
    chmodSync(path, 0o644);
    const argv = ["search", "dev", "-c", "am-core", "--since", "1h"];
    await h.plog(argv, { tenant: tenant() });
    await h.plog([...argv, "-o", "mine"], { tenant: tenant() });
    expect(readFileSync(join(h.home, "plog-out/.gitignore"), "utf8")).toMatch(/on purpose/);
    if (process.platform !== "win32") expect(mode("mine/events.jsonl")).toBe("644");
    expect(readFileSync(path, "utf8")).not.toContain("old");
  });

  it("writes no .gitignore for other folders, named like it or not", async () => {
    h.write("plog-out/notes.txt", "mine\n");
    const argv = ["search", "dev", "-c", "am-core", "--since", "1h", "-o"];
    for (const dir of ["runs", ".", "sub/plog-out/x", "plog-output"]) {
      await h.plog([...argv, dir], { tenant: tenant() });
    }
    const all = filesIn(".").filter((f) => f.endsWith(".gitignore"));
    expect(all).toEqual([]);
  });
});
