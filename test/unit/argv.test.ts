import { describe, expect, it } from "vitest";
import { preprocess, splitCommandLine } from "../../src/cli/argv";
import { UsageError } from "../../src/core/exit";

describe("preprocess", () => {
  it("takes help flags out wherever they are, keeping the highest level", () => {
    const p = preprocess(["search", "-h", "dev", "-hhh"]);
    expect(p.helpLevel).toBe(3);
    expect(p.rest).toEqual(["search", "dev"]);
  });

  it("maps the long help flags to their levels", () => {
    expect(preprocess(["--help"]).helpLevel).toBe(1);
    expect(preprocess(["--help-more"]).helpLevel).toBe(2);
    expect(preprocess(["--help-all"]).helpLevel).toBe(3);
    expect(preprocess(["-hh"]).helpLevel).toBe(2);
  });

  it("takes the shared options out, before or after the command", () => {
    const p = preprocess(["-v", "conn", "list", "--home", "./h"]);
    expect(p.shared).toEqual({ verbose: true, home: "./h" });
    expect(p.rest).toEqual(["conn", "list"]);
    expect(preprocess(["conn", "list", "--home=./x"]).shared.home).toBe("./x");
  });

  it("refuses --home without a folder", () => {
    expect(() => preprocess(["conn", "list", "--home"])).toThrow(UsageError);
    expect(() => preprocess(["--home", "-v"])).toThrow(UsageError);
  });

  it("keeps --json for the command when no help flag is given", () => {
    expect(preprocess(["--help", "--json"]).json).toBe(true);
    const p = preprocess(["search", "--json", "dev"]);
    expect(p.json).toBe(false);
    expect(p.rest).toEqual(["search", "--json", "dev"]);
  });

  it("leaves everything after -- alone", () => {
    const p = preprocess(["search", "--", "-h", "-v"]);
    expect(p.helpLevel).toBe(0);
    expect(p.shared.verbose).toBe(false);
    expect(p.rest).toEqual(["search", "--", "-h", "-v"]);
  });

  it("sees --version", () => {
    expect(preprocess(["--version"]).version).toBe(true);
  });
});

describe("splitCommandLine", () => {
  it("splits on spaces and keeps quoted text whole", () => {
    expect(splitCommandLine(`plog search dev -q '/payload co "SEVERE"' --since 1h`)).toEqual([
      "plog",
      "search",
      "dev",
      "-q",
      '/payload co "SEVERE"',
      "--since",
      "1h",
    ]);
  });

  it("handles double quotes with escapes and command substitution text", () => {
    expect(splitCommandLine(`plog token decode "$(plog token get dev)"`)).toEqual([
      "plog",
      "token",
      "decode",
      "$(plog token get dev)",
    ]);
    expect(splitCommandLine(`a "x \\"y\\""`)).toEqual(["a", 'x "y"']);
  });

  it("stops at a pipe, a redirect or a second command", () => {
    expect(splitCommandLine("plog skill show > out.md")).toEqual(["plog", "skill", "show"]);
    expect(splitCommandLine("plog conn delete dev --force && plog conn add dev")).toEqual([
      "plog",
      "conn",
      "delete",
      "dev",
      "--force",
    ]);
  });

  it("keeps placeholders like <key-id> as words", () => {
    expect(splitCommandLine("plog conn add dev --log-api-key <key-id>")).toContain("<key-id>");
  });

  it("rejects an unclosed quote", () => {
    expect(() => splitCommandLine("plog search 'oops")).toThrow(/unclosed quote/);
  });
});
