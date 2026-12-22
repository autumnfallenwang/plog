/**
 * The masker for what plog prints from events (tail --echo, and every analysis command): JWTs,
 * bearer and basic credentials, values of token-, secret- and password-like JSON fields,
 * Authorization and Cookie header values, and emails. Files always keep events as returned.
 */

const SENSITIVE_KEY =
  /^(authorization|cookie|set-cookie|x-api-secret|x-api-key|password|passwd|secret|client_secret|token|access_token|refresh_token|id_token|tokenid|assertion|code|otp)$/i;

/** A field whose value is never printed, whatever it looks like. */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

const RULES: ReadonlyArray<[RegExp, string]> = [
  // JWTs and JWEs: base64url JSON headers start with eyJ.
  [/\beyJ[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]*){2,4}/g, "<jwt>"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 <masked>"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, "<email>"],
];

/** Text with every JWT, credential and email in it replaced. */
export function maskText(text: string): string {
  let s = text;
  for (const [re, to] of RULES) s = s.replace(re, to);
  return s;
}

/** A value of any shape, masked: text by the rules, sensitive fields whole. */
export function maskValue(value: unknown): unknown {
  if (typeof value === "string") return maskText(value);
  if (Array.isArray(value)) return value.map(maskValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        SENSITIVE_KEY.test(k) && v !== null && v !== "" ? maskSecret(v) : maskValue(v),
      ]),
    );
  }
  return value;
}

/** A sensitive field keeps its shape (a list stays a list) but none of its content. */
function maskSecret(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(() => "<masked>");
  return "<masked>";
}

/** One event, masked, as a JSON line. */
export function maskEvent(event: unknown): string {
  return JSON.stringify(maskValue(event));
}
