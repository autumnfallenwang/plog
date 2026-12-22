import { ExitCode, UsageError } from "../core/exit";
import { printJson } from "../core/io";
import { addMark, marksFile } from "../core/marks";
import type { RunContext } from "../help/spec";
import { shown, word } from "./log-run";

/** plog mark: names this moment, for --from and --to (ADR 0025). */
export async function runMark(ctx: RunContext): Promise<ExitCode> {
  const { io } = ctx;
  const label = (ctx.args[0] as string).trim();
  if (label === "" || label.length > 80 || /[\r\n]/.test(label)) {
    throw new UsageError({
      message: "a mark's label is one line of 1 to 80 characters.",
      tries: ['plog mark "step 3"'],
    });
  }
  const { mark, before } = addMark(io, label);
  printJson(io, {
    command: "mark",
    label,
    at: mark.at,
    ...(before ? { was: before.at } : {}),
    use: `--from ${word(`mark:${label}`)}`,
    file: shown(io, marksFile(io)),
  });
  return ExitCode.Done;
}
