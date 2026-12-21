export type JsonResult = { ok: true; value: unknown } | { ok: false; problem: string };

/**
 * Parses JSON without repeating any of the text in the problem: the text may be a secret (a JWK,
 * a profile file), and V8's messages quote the input around the error.
 */
export function parseJsonQuietly(text: string): JsonResult {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e) {
    const at = /position (\d+)/.exec(String(e))?.[1];
    return { ok: false, problem: `isn't valid JSON${at ? ` (at character ${at})` : ""}` };
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
