/** Where a command writes and what it can read from its environment. Injected so tests run in-process. */
export interface Io {
  /** stdout: the command's result (a JSON summary, help text). */
  out(text: string): void;
  /** stderr: progress, warnings, errors. */
  err(text: string): void;
  env: Readonly<Record<string, string | undefined>>;
  /** Whether stdin is a terminal (a person can answer a prompt). */
  stdinIsTTY: boolean;
}

export function processIo(): Io {
  return {
    out: (text) => {
      process.stdout.write(text);
    },
    err: (text) => {
      process.stderr.write(text);
    },
    env: process.env,
    stdinIsTTY: Boolean(process.stdin.isTTY),
  };
}

/** Values of the shared options (ADR 0019), taken out of argv before a command parses its own. */
export interface SharedValues {
  verbose: boolean;
  /** `--home`, if given. */
  home: string | undefined;
}
