import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { parseDocument } from "yaml";
import { UsageError } from "./exit";
import { expandPath } from "./home";
import { type Io, warn } from "./io";
import { isPlainObject } from "./json";
import { closest } from "./suggest";

/**
 * `conn add --from-file`: a YAML file with pctl's keys, so a pctl connection file works
 * unchanged (ADR 0006). Read with YAML's failsafe schema, so every value stays the text that was
 * written (an all-digit key id is not turned into a number). Errors give the line, never the text.
 */

export const FILE_KEYS = [
  "platform",
  "sa_id",
  "sa_jwk",
  "sa_jwk_file",
  "log_api_key",
  "log_api_secret",
  "description",
] as const;

const ADMIN_KEYS = new Set(["admin_username", "admin_password"]);

/** A JWK as found: JSON text (an option, a file, a variable) or an object (YAML mapping). */
export interface JwkInput {
  value: string | Record<string, unknown>;
  /** Where it came from, for messages: "--sa-jwk-file ./key.json". */
  origin: string;
}

export interface ConnFileValues {
  platform?: string;
  description?: string;
  log_api_key?: string;
  log_api_secret?: string;
  sa_id?: string;
  sa_jwk?: JwkInput;
}

export function readTextFile(path: string, io: Io, what: string, option: string): string {
  const abs = expandPath(path, io);
  try {
    return readFileSync(abs, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? String(e);
    throw new UsageError({
      message: `can't read ${what} ${abs} (${code === "ENOENT" ? "no such file" : code}).`,
      why: `${option} names a file plog reads once.`,
    });
  }
}

export function readConnFile(path: string, io: Io): ConnFileValues {
  const abs = expandPath(path, io);
  const text = readTextFile(path, io, "the connection file", "--from-file");
  const doc = parseDocument(text, {
    schema: "failsafe",
    uniqueKeys: true,
    prettyErrors: true,
    logLevel: "silent",
  });
  const first = doc.errors[0];
  if (first) {
    const at = first.linePos?.[0];
    throw new UsageError({
      message: `${abs} isn't valid YAML${at ? ` (line ${at.line}, column ${at.col})` : ""}: ${first.code}.`,
      why: "--from-file reads pctl's connection format: one key: value per line.",
    });
  }
  const data: unknown = doc.toJS();
  if (!isPlainObject(data)) {
    throw new UsageError({
      message: `${abs} isn't a connection file: it must be key: value lines.`,
      why: `Keys: ${FILE_KEYS.join(", ")}.`,
    });
  }

  const values: ConnFileValues = {};
  const text_ = (key: string): string | undefined => {
    const v = data[key];
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "string") {
      throw new UsageError({
        message: `${key} in ${abs} must be a single value, not a list or mapping.`,
      });
    }
    return v.trim();
  };
  values.platform = text_("platform");
  values.description = text_("description");
  values.log_api_key = text_("log_api_key");
  values.log_api_secret = text_("log_api_secret");
  values.sa_id = text_("sa_id");

  const jwk = data.sa_jwk;
  if (isPlainObject(jwk)) {
    values.sa_jwk = { value: jwk, origin: `sa_jwk in ${abs}` };
  } else if (jwk !== undefined && jwk !== null && jwk !== "") {
    values.sa_jwk = { value: text_("sa_jwk") as string, origin: `sa_jwk in ${abs}` };
  }
  const jwkFile = text_("sa_jwk_file");
  if (jwkFile && values.sa_jwk) {
    warn(io, `${abs} has both sa_jwk and sa_jwk_file; using sa_jwk, as pctl does.`);
  } else if (jwkFile) {
    // Relative to the YAML file's folder, as pctl reads it.
    const keyPath = isAbsolute(jwkFile) ? jwkFile : resolve(dirname(abs), jwkFile);
    values.sa_jwk = {
      value: readTextFile(keyPath, io, "the key file (sa_jwk_file)", "sa_jwk_file"),
      origin: `sa_jwk_file ${keyPath}`,
    };
  }

  const admin = Object.keys(data).filter((k) => ADMIN_KEYS.has(k));
  if (admin.length) {
    warn(io, `ignored ${admin.join(" and ")} in ${abs}: plog never stores admin passwords.`);
  }
  for (const key of Object.keys(data)) {
    if (ADMIN_KEYS.has(key) || (FILE_KEYS as readonly string[]).includes(key)) continue;
    const guess = closest(key, FILE_KEYS);
    warn(io, `ignored unknown key ${key} in ${abs}${guess ? ` (did you mean ${guess}?)` : ""}.`);
  }
  return values;
}
