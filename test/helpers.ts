import { sep } from "node:path";
import type { Io } from "../src/core/io";
import { type MainOptions, main } from "../src/main";
import { VERSION } from "../src/version";

export interface RunResult {
  code: number;
  out: string;
  err: string;
  io: TestIo;
}

/** A fixed home folder, so help output doesn't depend on the machine running the tests. */
export const TEST_HOME = "/plog-test-home";
/** The clock every test runs at. */
export const TEST_NOW = "2026-12-21T18:00:00Z";

export interface TestIo extends Io {
  stdout: string;
  stderr: string;
  /** Each io.sleep() asked for, in ms (tests never really wait). */
  waits: number[];
  /** Each question io.ask() was given. */
  asked: string[];
  /** What the command registered for Ctrl-C, so a test can press it. */
  interrupt?: () => void;
}

export function memoryIo(env: Record<string, string> = {}, overrides: Partial<Io> = {}): TestIo {
  const io: TestIo = {
    stdout: "",
    stderr: "",
    waits: [],
    asked: [],
    out(text: string) {
      io.stdout += text;
    },
    err(text: string) {
      io.stderr += text;
    },
    env: { PLOG_HOME: TEST_HOME, ...env },
    stdinIsTTY: false,
    fetch: async () => {
      throw new Error("no network in tests: pass a fake tenant's fetch");
    },
    usesProxy: true,
    now: () => new Date(TEST_NOW),
    sleep: async (ms: number) => {
      io.waits.push(ms);
    },
    ask: async (question: string) => {
      io.asked.push(question);
      return "n";
    },
    readStdin: async () => "",
    homedir: "/plog-test-user",
    cwd: "/plog-test-cwd",
    onInterrupt: (handler) => {
      io.interrupt = handler;
      return () => {
        io.interrupt = undefined;
      };
    },
    ...overrides,
  };
  return io;
}

/** Runs plog in-process, as `plog <argv>`. */
export async function run(
  argv: readonly string[],
  env: Record<string, string> = {},
  options: MainOptions = {},
  overrides: Partial<Io> = {},
): Promise<RunResult> {
  const io = memoryIo(env, overrides);
  const code = await main(argv, io, options);
  return { code, out: io.stdout, err: io.stderr, io };
}

/** A path or a message with paths, as it reads on Linux and macOS: Windows writes \ in them. */
export function slashes(text: string): string {
  return text.split(sep).join("/");
}

/** Replaces the version, so snapshots don't change with every release. */
export function normalize(text: string): string {
  return text.split(VERSION).join("<version>");
}
