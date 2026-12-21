/** Exit codes shared by every command (ADR 0009, ADR 0019). */
export const ExitCode = {
  Done: 0,
  Failure: 1,
  Usage: 2,
  Auth: 3,
  Api: 4,
  Truncated: 5,
} as const;

export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

/** One-word meaning of each code, for help screens and `--help --json`. */
export const exitMeaning: Record<ExitCode, string> = {
  0: "done",
  1: "other failure",
  2: "usage error",
  3: "authentication error",
  4: "API error after retries",
  5: "truncated (with --strict)",
};

export interface PlogErrorParts {
  /** What went wrong, one sentence. */
  message: string;
  /** Why it matters or why plog refuses, one sentence. */
  why?: string;
  /** Corrected commands to run instead. */
  tries?: readonly string[];
}

/** An error that teaches: what went wrong, why, and the corrected command (ADR 0014). */
export class PlogError extends Error {
  readonly exitCode: ExitCode;
  readonly why: string | undefined;
  readonly tries: readonly string[];

  constructor(exitCode: ExitCode, parts: PlogErrorParts) {
    super(parts.message);
    this.name = "PlogError";
    this.exitCode = exitCode;
    this.why = parts.why;
    this.tries = parts.tries ?? [];
  }
}

export class UsageError extends PlogError {
  constructor(parts: PlogErrorParts) {
    super(ExitCode.Usage, parts);
    this.name = "UsageError";
  }
}

/** Renders an error in the three-part form every plog error uses. */
export function formatError(error: PlogError): string {
  const lines = [`error: ${error.message}`];
  if (error.why) lines.push(`  ${error.why}`);
  error.tries.forEach((cmd, i) => {
    lines.push(`${i === 0 ? "  try:  " : "        "}${cmd}`);
  });
  return `${lines.join("\n")}\n`;
}

/** The tenant refused a credential (exit 3). */
export class AuthError extends PlogError {
  constructor(parts: PlogErrorParts) {
    super(ExitCode.Auth, parts);
    this.name = "AuthError";
  }
}

/** The tenant couldn't be reached, or kept failing, after retries (exit 4). */
export class ApiError extends PlogError {
  constructor(parts: PlogErrorParts) {
    super(ExitCode.Api, parts);
    this.name = "ApiError";
  }
}
