import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { Io } from "./io";

/**
 * Where output goes (ADR 0028): events hold tokens and personal data, so the files plog creates
 * are their owner's only, and ./plog-out/ keeps itself out of git. What exists is left as it is.
 */

/** Files with events, or made from them. feed's are for a shipper, and don't use it. */
export const PRIVATE = 0o600;

/** The folder a file goes in, made if missing. */
export function makeFolder(io: Pick<Io, "cwd">, dir: string): void {
  mkdirSync(dir, { recursive: true });
  const out = join(io.cwd, "plog-out");
  const inside = relative(out, dir);
  if (inside === ".." || /^\.\.[/\\]/.test(inside) || isAbsolute(inside)) return;
  try {
    writeFileSync(join(out, ".gitignore"), "*\n", { flag: "wx" });
  } catch {
    // It has one already, or can't have one: neither is a reason to stop.
  }
}
