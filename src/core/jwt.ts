import { webcrypto } from "node:crypto";
import { isPlainObject, parseJsonQuietly } from "./json";

/**
 * JWTs without a library: decoding is base64url and JSON; signing the service-account assertion
 * (RS256) uses WebCrypto, which Node and Bun both have. Signatures of decoded tokens are not
 * checked: plog reads tokens, it doesn't vouch for them.
 */

export interface DecodedJwt {
  header: Record<string, unknown>;
  claims: Record<string, unknown>;
}

export type DecodeResult =
  | { ok: true; jwt: DecodedJwt }
  /** encrypted: a JWE, whose claims only the issuer can read. */
  | { ok: false; problem: string; encrypted?: boolean };

function base64urlJson(part: string): Record<string, unknown> | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(part)) return undefined;
  const parsed = parseJsonQuietly(Buffer.from(part, "base64url").toString("utf8"));
  return parsed.ok && isPlainObject(parsed.value) ? parsed.value : undefined;
}

/** Accepts a bare token or "Bearer <token>" (what `token get -f bearer` prints). */
export function decodeJwt(input: string): DecodeResult {
  const token = input.trim().replace(/^Bearer\s+/i, "");
  const parts = token.split(".");
  if (parts.length === 5) {
    return {
      ok: false,
      problem:
        "it's an encrypted token (JWE, five parts): its claims can't be read without the key",
      encrypted: true,
    };
  }
  if (parts.length !== 3) {
    return {
      ok: false,
      problem: `a JWT has three parts separated by dots; this has ${parts.length}`,
    };
  }
  const header = base64urlJson(parts[0] as string);
  if (!header) return { ok: false, problem: "its first part isn't base64url-encoded JSON" };
  const claims = base64urlJson(parts[1] as string);
  if (!claims) return { ok: false, problem: "its second part isn't base64url-encoded JSON" };
  return { ok: true, jwt: { header, claims } };
}

/** A NumericDate claim (seconds since 1970) as an ISO time, or null. */
export function claimTime(claims: Record<string, unknown>, name: string): string | null {
  const v = claims[name];
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const d = new Date(v * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().replace(/\.000Z$/, "Z");
}

// ---- service-account keys ---------------------------------------------------------------------

const RS256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

/** Why a JWK can't sign the assertion, or undefined if it can. Never quotes the key. */
export function jwkProblem(jwk: unknown): string | undefined {
  if (!isPlainObject(jwk)) return "isn't a JSON object";
  if (jwk.kty !== "RSA") return `is a ${String(jwk.kty ?? "key without kty")}, not an RSA key`;
  for (const member of ["n", "e"]) {
    if (typeof jwk[member] !== "string") return `has no "${member}": it isn't a complete RSA key`;
  }
  if (typeof jwk.d !== "string")
    return "is a public key; the service account needs its private key";
  return undefined;
}

async function importKey(jwk: Record<string, unknown>): Promise<webcrypto.CryptoKey> {
  // alg, use and key_ops only restrict how WebCrypto may use the key; the key itself is the rest.
  const { alg: _alg, use: _use, key_ops: _ops, ext: _ext, ...material } = jwk;
  return webcrypto.subtle.importKey("jwk", material as webcrypto.JsonWebKey, RS256, false, [
    "sign",
  ]);
}

/** Checks that the key really imports, beyond its shape. Undefined if it does. */
export async function jwkImportProblem(jwk: Record<string, unknown>): Promise<string | undefined> {
  try {
    await importKey(jwk);
    return undefined;
  } catch {
    return "can't be loaded as an RSA private key (a member is missing or damaged)";
  }
}

function base64url(data: string | Uint8Array): string {
  return Buffer.from(data).toString("base64url");
}

/** A signed RS256 JWT with these claims. */
export async function signRs256(
  claims: Record<string, unknown>,
  jwk: Record<string, unknown>,
): Promise<string> {
  const input = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(JSON.stringify(claims))}`;
  const key = await importKey(jwk);
  const signature = await webcrypto.subtle.sign(RS256, key, new TextEncoder().encode(input));
  return `${input}.${base64url(new Uint8Array(signature))}`;
}
