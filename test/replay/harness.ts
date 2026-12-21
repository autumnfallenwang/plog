import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach } from "vitest";
import type { Io } from "../../src/core/io";
import { type FakeTenant, fakeTenant } from "../fixtures/tenant";
import { type RunResult, run } from "../helpers";

/**
 * Runs commands against a fake tenant with a fresh plog folder per test (ADR 0019: tests never
 * touch the real profiles). The temporary folder is also the working folder, for relative paths.
 */
export interface Harness {
  home: string;
  /** `plog <argv>`; the summary on stdout parsed, if it is JSON. */
  plog(argv: readonly string[], options?: PlogOptions): Promise<PlogResult>;
  /** Writes a file under the temporary folder and returns its path. */
  write(name: string, text: string): string;
  /** connections.json as stored, or undefined if there is none. */
  stored(): { version: number; profiles: Record<string, Record<string, unknown>> } | undefined;
}

export interface PlogOptions {
  env?: Record<string, string>;
  tenant?: FakeTenant;
  io?: Partial<Io>;
}

export interface PlogResult extends RunResult {
  tenant: FakeTenant;
  // biome-ignore lint/suspicious/noExplicitAny: tests read summary fields freely
  json: any;
}

export function useHarness(): Harness {
  const h = { home: "" } as Harness;
  beforeEach(() => {
    h.home = mkdtempSync(join(tmpdir(), "plog-test-"));
  });
  afterEach(() => {
    rmSync(h.home, { recursive: true, force: true });
  });
  h.plog = async (argv, options = {}) => {
    const tenant = options.tenant ?? fakeTenant();
    const r = await run(
      argv,
      { PLOG_HOME: h.home, ...options.env },
      {},
      { fetch: tenant.fetch, cwd: h.home, ...options.io },
    );
    let json: unknown;
    try {
      json = JSON.parse(r.out);
    } catch {
      json = undefined;
    }
    return { ...r, tenant, json };
  };
  h.write = (name, text) => {
    const path = join(h.home, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  h.stored = () => {
    try {
      return JSON.parse(readFileSync(join(h.home, "connections.json"), "utf8"));
    } catch {
      return undefined;
    }
  };
  return h;
}
