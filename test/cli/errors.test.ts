import { describe, expect, it } from "vitest";
import { allCommands } from "../../src/commands/index";
import { run } from "../helpers";

describe("exit codes and errors that teach (ADR 0009, 0014, 0019)", () => {
  it("prints the version", async () => {
    const r = await run(["--version"]);
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(r.out).toMatch(/^\d+\.\d+\.\d+(-[\w.]+)?\n$/);
  });

  it("an unknown command is a usage error with a suggestion", async () => {
    const r = await run(["serch", "dev"]);
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
    expect(r.err).toMatch(/^error: unknown command 'serch' \(did you mean search\?\)/);
    expect(r.err).toMatch(/try: {2}plog search -h/);
  });

  it("an unknown subcommand names its group", async () => {
    const r = await run(["conn", "ad", "dev"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/unknown command 'ad' for plog conn \(did you mean add\?\)/);
  });

  it("a help topic typed as a command points to plog help", async () => {
    const r = await run(["filters"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/try: {2}plog help filters/);
  });

  it("an unknown option is a usage error with a suggestion", async () => {
    const r = await run(["search", "dev", "-c", "am-core", "--sinse", "30m"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/unknown option '--sinse' \(did you mean --since\?\)/);
    expect(r.err).toMatch(/try: {2}plog search -h/);
  });

  describe("pctl's option names (ADR 0006)", () => {
    it("points from pctl's -c to --from-file, with the fixed command", async () => {
      const r = await run(["conn", "add", "dev", "-c", "./staging conn.yaml", "--no-validate"]);
      expect(r.code).toBe(2);
      expect(r.err).toBe(
        [
          "error: unknown option '-c': that's pctl's name; plog calls it --from-file.",
          "  -c means --source in plog's log commands.",
          "  try:  plog conn add dev --from-file './staging conn.yaml' --no-validate",
          "",
        ].join("\n"),
      );
    });

    it("keeps the --name=value form", async () => {
      const r = await run(["conn", "add", "dev", "--config=./x.yaml"]);
      expect(r.err).toMatch(/try: {2}plog conn add dev --from-file=\.\/x\.yaml\n/);
    });

    it("drops every pctl-only option at once, and never repeats a secret", async () => {
      const argv = [
        "conn",
        "add",
        "dev",
        "--log-api-key",
        "k",
        "--log-api-secret",
        "TYPED-SECRET-1",
      ];
      const more = [
        "--admin-password",
        "TYPED-PASSWORD",
        "--admin-username",
        "bob",
        "-c",
        "x.yaml",
      ];
      const r = await run([...argv, ...more, "--sa-jwk", '{"d":"TYPED-KEY"}']);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/^error: pctl's --admin-password isn't in plog\.\n/);
      expect(r.err).toMatch(/plog never stores admin passwords\. -c means --source/);
      expect(r.err).toContain(
        "try:  plog conn add dev --log-api-key k --log-api-secret <secret> --from-file x.yaml --sa-jwk <json>\n",
      );
      for (const s of ["TYPED-SECRET-1", "TYPED-PASSWORD", "TYPED-KEY", "bob"]) {
        expect(r.err).not.toContain(s);
      }
    });

    it("masks a secret given as --name=value", async () => {
      const r = await run([
        "conn",
        "add",
        "dev",
        "--log-api-secret=TYPED-SECRET-2",
        "-c",
        "x.yaml",
      ]);
      expect(r.err).toMatch(
        /try: {2}plog conn add dev --log-api-secret=<secret> --from-file x\.yaml/,
      );
      expect(r.err).not.toContain("TYPED-SECRET-2");
    });

    it("leaves other unknown options to the usual message", async () => {
      const r = await run(["conn", "add", "dev", "--platfrom", "x"]);
      expect(r.err).toMatch(/unknown option '--platfrom' \(did you mean --platform\?\)/);
    });
  });

  describe("an option given twice (commander would keep the last one without a word)", () => {
    const line = async (...argv: string[]) => {
      const r = await run(argv);
      expect(r.code).toBe(2);
      return r.err;
    };

    it("joins lists and filters in the corrected command", async () => {
      const lists = await line("search", "dev", "-c", "am-core", "--since", "1h", "-c", "idm-core");
      expect(lists).toMatch(/^error: --source is given twice\.\n/);
      expect(lists).toContain("try:  plog search dev -c am-core,idm-core --since 1h\n");
      const forms = await line(
        "stats",
        "dev",
        "-cam-core",
        "--source=idm-core,am-core",
        "--since",
        "1h",
      );
      expect(forms).toContain("try:  plog stats dev -c am-core,idm-core --since 1h\n");
      const filters = await line("search", "dev", "-c", "a", "-q", "/a pr", "--query", "/b pr");
      expect(filters).toContain("-q '(/a pr) and (/b pr)'\n");
    });

    it("shows a command for each value of any other option, and no secret", async () => {
      const since = await line("search", "dev", "-c", "a", "--since", "1h", "--since", "2h");
      expect(since).toContain("plog search dev -c a --since 1h\n");
      expect(since).toContain("plog search dev -c a --since 2h\n");
      const secret = await line(
        ...["conn", "add", "dev", "--log-api-secret", "TYPED-1", "--log-api-secret", "TYPED-2"],
      );
      expect(secret).not.toContain("TYPED");
      expect(await line("search", "dev", "--home", "a", "--home", "b")).toContain("--home");
    });

    it("a switch given twice is the same switch", async () => {
      const r = await run(["search", "dev", "--strict", "--strict"]);
      expect(r.err).not.toContain("given twice");
    });
  });

  describe("pctl's --days next to a window", () => {
    const tried = async (...argv: string[]) =>
      (await run(["search", "dev", "-c", "am-core", ...argv])).err.match(/try: {2}(.*)/)?.[1];
    const [from, to] = ["2026-12-20T00:00:00Z", "2026-12-21T00:00:00Z"];

    it("never suggests two windows", async () => {
      const base = "plog search dev -c am-core";
      expect(await tried("--days", "7")).toBe(`${base} --since 7d`);
      expect(await tried("--days", "7", "--from", from, "--to", to)).toBe(
        `${base} --from ${from} --to ${to}`,
      );
      expect(await tried("--from", from, "--days", "7")).toBe(`${base} --since 7d`);
      expect(await tried("--days", "7", "--since", "2h")).toBe(`${base} --since 2h`);
      expect(await tried("--component", "idm-core", "--since", "2h")).toBe(
        "plog search dev -c am-core,idm-core --since 2h",
      );
    });
  });

  it("a value outside the choices is a usage error", async () => {
    const r = await run(["search", "dev", "-c", "am-core", "--since", "1h", "--level", "fatal"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/'fatal' is invalid/);
  });

  it("a missing argument is a usage error", async () => {
    const r = await run(["conn", "show"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/missing required argument 'name'/);
  });

  it("too many arguments is a usage error", async () => {
    const r = await run(["conn", "list", "extra"]);
    expect(r.code).toBe(2);
  });

  it("an option before the command is a usage error", async () => {
    const r = await run(["-c", "am-core", "search"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/'-c' comes before a command/);
  });

  it("--json without a help flag says what it is for", async () => {
    const r = await run(["--json"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/try: {2}plog --help --json/);
  });

  it("an unknown help topic lists the topics", async () => {
    const r = await run(["help", "filtres"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/did you mean filters\?/);
    expect(r.err).toMatch(/Topics: sources, filters/);
  });

  it("a group with options but no command is a usage error", async () => {
    const r = await run(["conn", "--force"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/plog conn needs a command/);
  });

  it("help options work with -v and --home anywhere", async () => {
    expect((await run(["-v", "search", "-h"])).code).toBe(0);
    expect((await run(["search", "--home", "./h", "-h"])).code).toBe(0);
  });

  it.each(
    allCommands()
      .filter((c) => c.milestone)
      .map((c) => [c.path.join(" "), c] as const),
  )("plog %s says it isn't built yet, and when it will be (exit 1)", async (_, spec) => {
    const argv = [...spec.path, ...spec.args.filter((a) => a.required).map(() => "dev")];
    if (spec.path[0] === "search" || spec.path[0] === "tail") argv.push("-c", "am-core");
    const r = await run(argv);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(new RegExp(`is not built yet\\.\\n.*milestone ${spec.milestone}`));
  });
});
