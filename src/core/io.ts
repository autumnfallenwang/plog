import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { systemNetwork } from "./network";

/**
 * Everything a command touches outside its own memory: output streams, environment, network,
 * clock, terminal. Injected so tests run commands in-process against a fake tenant.
 */
export interface Io {
  /** stdout: the command's result (a JSON summary, help text). */
  out(text: string): void;
  /** stderr: progress, warnings, errors. */
  err(text: string): void;
  env: Readonly<Record<string, string | undefined>>;
  /** Whether stdin is a terminal (a person can answer a prompt). */
  stdinIsTTY: boolean;
  /** HTTP. Tests pass a fake tenant. */
  fetch: typeof globalThis.fetch;
  /** Whether fetch goes through the proxy named in HTTPS_PROXY (an older Node's doesn't). */
  usesProxy: boolean;
  /** The clock. */
  now(): Date;
  /** Waits between retries. Tests record the wait instead of waiting. */
  sleep(ms: number): Promise<void>;
  /** Asks a person on the terminal and returns the answer. Only called when stdinIsTTY. */
  ask(question: string): Promise<string>;
  /** All of stdin, for arguments given as `-`. */
  readStdin(): Promise<string>;
  /** The user's home folder, for `~` in paths. */
  homedir: string;
  /** The working folder, for relative paths. */
  cwd: string;
  /** Calls `handler` on Ctrl-C (or SIGTERM) instead of exiting; returns the undo. */
  onInterrupt(handler: () => void): () => void;
}

export function processIo(): Io {
  const network = systemNetwork(process.env);
  return {
    out: (text) => {
      process.stdout.write(text);
    },
    err: (text) => {
      process.stderr.write(text);
    },
    env: process.env,
    stdinIsTTY: Boolean(process.stdin.isTTY),
    fetch: network.fetch,
    usesProxy: network.usesProxy,
    now: () => new Date(),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    ask: async (question) => {
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    },
    readStdin: async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks).toString("utf8");
    },
    homedir: homedir(),
    cwd: process.cwd(),
    onInterrupt: (handler) => {
      const h = () => handler();
      process.on("SIGINT", h);
      process.on("SIGTERM", h);
      return () => {
        process.off("SIGINT", h);
        process.off("SIGTERM", h);
      };
    },
  };
}

/** Values of the shared options (ADR 0019), taken out of argv before a command parses its own. */
export interface SharedValues {
  verbose: boolean;
  /** `--home`, if given. */
  home: string | undefined;
}

/** Prints one JSON document on stdout: the command's summary (ADR 0009). */
export function printJson(io: Io, value: unknown): void {
  io.out(`${JSON.stringify(value, null, 2)}\n`);
}

/**
 * The same document with every small object or list of plain values on one line, so a table of
 * buckets or patterns stays a screen long. Used by the analysis commands.
 */
export function printCompact(io: Io, value: unknown): void {
  io.out(`${compactJson(value, "")}\n`);
}

function compactJson(value: unknown, indent: string): string {
  if (typeof value !== "object" || value === null) return JSON.stringify(value) ?? "null";
  const entries: Array<[string | undefined, unknown]> = Array.isArray(value)
    ? value.map((v) => [undefined, v])
    : Object.entries(value).filter(([, v]) => v !== undefined);
  const [open, close] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
  const plain = entries.every(([, v]) => typeof v !== "object" || v === null);
  const inline = JSON.stringify(value).length <= 100 && plain;
  if (entries.length === 0) return `${open}${close}`;
  const inner = `${indent}  `;
  const parts = entries.map(
    ([k, v]) =>
      `${k === undefined ? "" : `${JSON.stringify(k)}: `}${compactJson(v, inline ? "" : inner)}`,
  );
  if (inline && indent !== "") return `${open}${parts.join(", ")}${close}`;
  return `${open}\n${parts.map((p) => inner + p).join(",\n")}\n${indent}${close}`;
}

/** A `warning: …` line on stderr. */
export function warn(io: Io, text: string): void {
  io.err(`warning: ${text}\n`);
}
