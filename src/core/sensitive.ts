/**
 * Patterns for things that must never be committed or shipped: tenant hosts, emails, tokens,
 * private keys and secrets. Used by the no-secrets check (scripts/check-no-secrets.ts) and the
 * help lint. Placeholders such as `openam-<tenant>.id.forgerock.io` and `<secret>` don't match.
 */

export interface Finding {
  kind: string;
  line: number;
  /** The match, shortened so the report doesn't repeat the secret. */
  excerpt: string;
}

interface Pattern {
  kind: string;
  re: RegExp;
  /** Matches that are fine (documentation domains, placeholders). */
  allow?: (match: string) => boolean;
}

const ALLOWED_EMAIL_DOMAINS = [
  "example.com",
  "example.org",
  "example.net",
  "anthropic.com",
  "users.noreply.github.com",
];

const PATTERNS: readonly Pattern[] = [
  {
    kind: "tenant host",
    re: /\b[a-z0-9][a-z0-9-]*\.(?:id\.forgerock\.io|forgeblocks\.com)\b/gi,
  },
  {
    kind: "email",
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
    allow: (m) => ALLOWED_EMAIL_DOMAINS.some((d) => m.toLowerCase().endsWith(`@${d}`)),
  },
  { kind: "JWT", re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g },
  { kind: "private key", re: /-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}/g },
  { kind: "JWK private key", re: /"d"\s*:\s*"[A-Za-z0-9_-]{20,}"/g },
  { kind: "bearer token", re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g },
  {
    kind: "secret value",
    re: /\b(?:api[_-]?secret|log_api_secret|client_secret|password)["']?\s*[:=]\s*["'][^"'\s<>{}$]{8,}["']/gi,
  },
];

function shorten(match: string): string {
  return match.length <= 12 ? match : `${match.slice(0, 8)}…`;
}

export function findSensitive(text: string): Finding[] {
  const findings: Finding[] = [];
  for (const p of PATTERNS) {
    for (const m of text.matchAll(p.re)) {
      if (p.allow?.(m[0])) continue;
      const line = text.slice(0, m.index).split("\n").length;
      findings.push({ kind: p.kind, line, excerpt: shorten(m[0]) });
    }
  }
  return findings.sort((a, b) => a.line - b.line);
}
