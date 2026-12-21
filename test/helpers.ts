import type { Io } from "../src/core/io";
import { type MainOptions, main } from "../src/main";
import { VERSION } from "../src/version";

export interface RunResult {
  code: number;
  out: string;
  err: string;
}

/** A fixed home folder, so help output doesn't depend on the machine running the tests. */
export const TEST_HOME = "/plog-test-home";

export function memoryIo(
  env: Record<string, string> = {},
): Io & { stdout: string; stderr: string } {
  const io = {
    stdout: "",
    stderr: "",
    out(text: string) {
      io.stdout += text;
    },
    err(text: string) {
      io.stderr += text;
    },
    env: { PLOG_HOME: TEST_HOME, ...env },
    stdinIsTTY: false,
  };
  return io;
}

/** Runs plog in-process, as `plog <argv>`. */
export async function run(
  argv: readonly string[],
  env: Record<string, string> = {},
  options: MainOptions = {},
): Promise<RunResult> {
  const io = memoryIo(env);
  const code = await main(argv, io, options);
  return { code, out: io.stdout, err: io.stderr };
}

/** Replaces the version, so snapshots don't change with every release. */
export function normalize(text: string): string {
  return text.split(VERSION).join("<version>");
}
