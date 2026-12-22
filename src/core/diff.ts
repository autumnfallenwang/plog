import { isPlainObject } from "./json";
import { isSensitiveKey, maskValue } from "./mask";

/**
 * What changed between two versions of a config object, as paths (ADR 0024). Values are masked
 * here, before anything else sees them: secret-looking keys, encrypted values, tokens, emails.
 */

export interface Change {
  path: string;
  /** Missing for something added. */
  from?: string;
  /** Missing for something removed. */
  to?: string;
}

/** Fields every save rewrites; they are not a change. */
const BOOKKEEPING = new Set(["_rev", "lastModifiedDate", "lastModifiedBy"]);
const SECRET = /pass(word|wd|phrase)?$|secret|credential|private_?key|api_?key|token$/i;

export function diff(before: unknown, after: unknown): Change[] {
  const out: Change[] = [];
  walk(before, after, "", false, out);
  return out;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function walk(a: unknown, b: unknown, path: string, secret: boolean, out: Change[]): void {
  if (same(a, b)) return;
  if (isPlainObject(a) && isPlainObject(b) && !encrypted(a) && !encrypted(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (path === "" && BOOKKEEPING.has(k)) continue;
      const p = `${path}/${k.replaceAll("~", "~0").replaceAll("/", "~1")}`;
      const hide = secret || isSensitiveKey(k) || SECRET.test(k);
      if (!Object.hasOwn(a, k)) out.push({ path: p, to: show(b[k], hide) });
      else if (!Object.hasOwn(b, k)) out.push({ path: p, from: show(a[k], hide) });
      else walk(a[k], b[k], p, hide, out);
    }
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length === b.length) {
      for (const [i, x] of a.entries()) walk(x, b[i], `${path}/${i}`, secret, out);
      return;
    }
    // Entries were added or removed: name those, not every entry after them.
    const left = new Map<string, number>();
    for (const x of a) left.set(JSON.stringify(x), (left.get(JSON.stringify(x)) ?? 0) + 1);
    for (const [i, x] of b.entries()) {
      const n = left.get(JSON.stringify(x)) ?? 0;
      if (n > 0) left.set(JSON.stringify(x), n - 1);
      else out.push({ path: `${path}/${i}`, to: show(x, secret) });
    }
    for (const [i, x] of a.entries()) {
      const n = left.get(JSON.stringify(x)) ?? 0;
      if (n === 0) continue;
      left.set(JSON.stringify(x), n - 1);
      out.push({ path: `${path}/${i}`, from: show(x, secret) });
    }
    return;
  }
  if (
    typeof a === "string" &&
    typeof b === "string" &&
    (a.includes("\n") || b.includes("\n")) &&
    !secret
  ) {
    const [added, removed] = lineChanges(a, b);
    out.push({
      path: path || "/",
      from: `${a.split("\n").length} lines`,
      to: `${b.split("\n").length} lines (+${added} −${removed})`,
    });
    return;
  }
  out.push({ path: path || "/", from: show(a, secret), to: show(b, secret) });
}

/** IDM stores an encrypted value as {"$crypto": …}; it is written anew on every save. */
function encrypted(v: unknown): boolean {
  return isPlainObject(v) && Object.hasOwn(v, "$crypto");
}

function show(v: unknown, secret: boolean): string {
  if (encrypted(v)) return "<encrypted>";
  if (secret) {
    // A placeholder names an ESV and holds no secret itself.
    if (typeof v === "string" && /^&\{[\w.|-]+\}$/.test(v)) return v;
    if (v === null || v === "" || typeof v === "boolean") return JSON.stringify(v);
    return "<masked>";
  }
  if (typeof v === "string") {
    if (v.includes("\n")) return `text, ${v.split("\n").length} lines`;
    return maskValue(v) as string;
  }
  return JSON.stringify(hideSecrets(maskValue(v))) ?? String(v);
}

/** Secrets inside an added or removed object, by the same rule as for a changed field. */
function hideSecrets(v: unknown): unknown {
  if (encrypted(v)) return "<encrypted>";
  if (Array.isArray(v)) return v.map(hideSecrets);
  if (!isPlainObject(v)) return v;
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => [
      k,
      SECRET.test(k) && x !== null && x !== "" && typeof x !== "boolean"
        ? show(x, true)
        : hideSecrets(x),
    ]),
  );
}

/** Lines added and removed, counted without regard to moves. */
function lineChanges(a: string, b: string): [number, number] {
  const left = new Map<string, number>();
  for (const l of a.split("\n")) left.set(l, (left.get(l) ?? 0) + 1);
  let added = 0;
  for (const l of b.split("\n")) {
    const n = left.get(l) ?? 0;
    if (n > 0) left.set(l, n - 1);
    else added++;
  }
  return [added, [...left.values()].reduce((x, y) => x + y, 0)];
}

/** Lists that hold the same entry twice after the change and didn't before: `/list/13 = /list/12`. */
export function newDuplicates(before: unknown, after: unknown, path = ""): string[] {
  if (same(before, after)) return [];
  if (Array.isArray(after)) {
    const seen = new Map<string, number>();
    const pairs: string[] = [];
    for (const [i, x] of after.entries()) {
      const text = JSON.stringify(x);
      const first = seen.get(text);
      if (first === undefined) seen.set(text, i);
      else if (typeof x === "object") pairs.push(`${path}/${i} = ${path}/${first}`);
    }
    const had = Array.isArray(before)
      ? before.length - new Set(before.map((x) => JSON.stringify(x))).size
      : 0;
    return pairs.length > had ? pairs.slice(had) : [];
  }
  if (!isPlainObject(after)) return [];
  const old = isPlainObject(before) ? before : {};
  return Object.entries(after).flatMap(([k, v]) => newDuplicates(old[k], v, `${path}/${k}`));
}
