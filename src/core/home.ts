import type { SharedValues } from "./io";

export const DEFAULT_HOME = "~/.plog";

export interface HomeChoice {
  /** The folder as given (not resolved, so help output is the same on every OS). */
  dir: string;
  from: "--home" | "PLOG_HOME" | "default";
}

/** plog's folder: `--home` wins over `PLOG_HOME`, which wins over `~/.plog` (ADR 0019). */
export function chooseHome(
  shared: SharedValues,
  env: Readonly<Record<string, string | undefined>>,
): HomeChoice {
  if (shared.home) return { dir: shared.home, from: "--home" };
  const fromEnv = env.PLOG_HOME;
  if (fromEnv) return { dir: fromEnv, from: "PLOG_HOME" };
  return { dir: DEFAULT_HOME, from: "default" };
}
