import { describe, expect, it } from "vitest";
import { allCommands } from "../../src/commands/index";
import { formatError, UsageError } from "../../src/core/exit";
import { closest } from "../../src/core/suggest";
import { renderCommandHelp, WIDTH, wrap } from "../../src/help/render";

describe("wrap", () => {
  it("breaks at word boundaries within the width", () => {
    expect(wrap("aaa bbb ccc ddd", 7)).toEqual(["aaa bbb", "ccc ddd"]);
  });

  it("indents continuation lines", () => {
    expect(wrap("aaa bbb ccc", 7, 2)).toEqual(["aaa bbb", "  ccc"]);
  });

  it("keeps a word longer than the width on its own line", () => {
    expect(wrap("a verylongword b", 5)).toEqual(["a", "verylongword", "b"]);
  });
});

describe("help text", () => {
  it("keeps prose within the fixed width (examples and usage may run longer)", () => {
    for (const spec of allCommands()) {
      for (const level of [1, 2, 3] as const) {
        const text = renderCommandHelp(spec, level);
        const examples = new Set(spec.examples.map((e) => `  ${e.cmd}`));
        for (const line of text.split("\n")) {
          if (examples.has(line)) continue;
          expect(line.length, `${spec.path.join(" ")} -h${level}: ${line}`).toBeLessThanOrEqual(
            WIDTH,
          );
        }
      }
    }
  });
});

describe("errors that teach", () => {
  it("print what, why and the corrected commands", () => {
    const e = new UsageError({
      message: "search needs a time window.",
      why: "plog never assumes one.",
      tries: [
        "plog search prod -c am-core --since 30m",
        "plog search prod -c am-core --from a --to b",
      ],
    });
    expect(formatError(e)).toBe(
      "error: search needs a time window.\n" +
        "  plog never assumes one.\n" +
        "  try:  plog search prod -c am-core --since 30m\n" +
        "        plog search prod -c am-core --from a --to b\n",
    );
  });
});

describe("closest", () => {
  it("suggests a near miss or a completion", () => {
    expect(closest("serch", ["search", "tail"])).toBe("search");
    expect(closest("val", ["validate", "delete"])).toBe("validate");
  });

  it("suggests nothing for an unrelated word", () => {
    expect(closest("banana", ["search", "tail"])).toBeUndefined();
  });
});
