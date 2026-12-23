/**
 * What `--mask` hides in what plog prints from events (ADR 0032): JWTs, bearer and basic
 * credentials, values of secret-looking fields, Authorization and Cookie values, cookies written in
 * a text, and emails. Without it everything is printed as the tenant sent it. A help, not a
 * guarantee: a secret that looks like an ordinary word stays. The events files are never masked.
 */

const NAMED =
  "authorization|cookie|set-cookie|x-api-secret|x-api-key|password|passwd|client_secret|access_token|refresh_token|id_token|tokenid|assertion";
const SENSITIVE_KEY = new RegExp(`^(${NAMED}|secret|token|code|otp)$`, "i");
/** Config objects name their secrets in more ways: bindPassword, sharedSecret, privateKey. */
const SECRET_KEY = /pass(word|wd|phrase)?$|secret|credential|private_?key|api_?key|token$/i;

/** A field whose value `--mask` hides, whatever it looks like. */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key) || SECRET_KEY.test(key);
}

type Rule = [RegExp, string | ((found: string) => string)];

/**
 * What stands in a pattern for a part that differs: `<n>`, `<id>`, `<json:a,b>`. A value may begin
 * or go on with one: the number at the start of a cookie's value is `<n>` there.
 */
const STANDIN = "<[a-z*][^<>\\s]{0,200}>";
/** A value in a text: it ends where the next pair or the text around it begins. */
const VALUE = `(?:${STANDIN}|[^;,&\\s"'<>()[\\]{}])+`;
/** `name=value`, the value in quotes or not. */
const PAIR = new RegExp(`(?<![\\w.%-])([\\w.%-]+=)("[^"\\n]*"|${VALUE})`, "g");
const hideValues = (text: string) => text.replace(PAIR, "$1<masked>");

// Each starts only where a word does: from every letter of a long token it would take minutes.
const RULES: readonly Rule[] = [
  // JWTs and JWEs: base64url JSON headers start with eyJ.
  [/\beyJ[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]*){2,4}/g, "<jwt>"],
  [
    new RegExp(`\\b(Bearer|Basic)\\s+(?:${STANDIN}[\\w.~+/=-]+|[\\w.~+/=-]{8,})`, "gi"),
    "$1 <masked>",
  ],
  // JSON inside a message, its quotes escaped or not; and a form's or a URL's fields.
  [new RegExp(`(\\\\?"(?:${NAMED})\\\\?"\\s*:\\s*\\\\?")[^"\\\\]+`, "gi"), "$1<masked>"],
  [new RegExp(`(?<![\\w-])((?:${NAMED})=)${VALUE}`, "gi"), "$1<masked>"],
  // Cookies: two or more pairs joined by semicolons, and any pair soon after the word.
  [/(?<![\w.%-])[\w.%-]+=[^;\s"']*(?:;\s*[\w.%-]+=[^;\s"']*)+/g, hideValues],
  [/cookies?[^\n]{0,300}/gi, hideValues],
  [
    /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
    "<email>",
  ],
];

/** Text with every JWT, credential, cookie value and email in it replaced. */
export function maskText(text: string): string {
  let s = text;
  for (const [re, to] of RULES) {
    s = typeof to === "string" ? s.replace(re, to) : s.replace(re, to);
  }
  return s;
}

/** What a command prints its texts through: as they are, or masked with --mask. */
export function printer(mask: boolean | undefined): (text: string) => string {
  return mask ? maskText : (s) => s;
}

/** A value of any shape, masked: text by the rules, sensitive fields whole. */
export function maskValue(value: unknown): unknown {
  if (typeof value === "string") return maskText(value);
  if (Array.isArray(value)) return value.map(maskValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, isSensitiveKey(k) ? maskSecret(v) : maskValue(v)]),
    );
  }
  return value;
}

/**
 * A sensitive field keeps its shape (a list stays a list) but none of its content. An empty value
 * and a yes or no hold no secret, and a placeholder (`&{esv.name}`) only names one.
 */
export function maskSecret(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(maskSecret);
  if (v === null || v === "" || typeof v === "boolean") return v;
  if (typeof v === "string" && /^&\{[\w.|-]+\}$/.test(v)) return v;
  return "<masked>";
}

/** One event, masked, as a JSON line. */
export function maskEvent(event: unknown): string {
  return JSON.stringify(maskValue(event));
}
