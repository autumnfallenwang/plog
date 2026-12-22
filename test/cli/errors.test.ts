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
