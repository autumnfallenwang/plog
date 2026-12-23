import { isPlainObject } from "./json";
import { isSensitiveKey, maskSecret, maskText, maskValue } from "./mask";

/**
 * What changed between two versions of a config object, as paths (ADR 0024). Values are as the
 * tenant logged them; with `mask` (--mask, ADR 0032) secret-looking fields, tokens and emails are
 * hidden here, where the field's name is still known. An encrypted value is never shown: every
 * save writes it anew, so its text says nothing.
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

/** Who is asking: whether to mask, and whether this value is inside a secret-looking field. */
interface How {
  mask: boolean;
  secret: boolean;
}

export function diff(before: unknown, after: unknown, mask = false): Change[] {
  const out: Change[] = [];
  walk(before, after, "", { mask, secret: false }, out);
  return out;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function walk(a: unknown, b: unknown, path: string, how: How, out: Change[]): void {
  if (same(a, b)) return;
  if (isPlainObject(a) && isPlainObject(b) && !encrypted(a) && !encrypted(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (path === "" && BOOKKEEPING.has(k)) continue;
      const p = `${path}/${k.replaceAll("~", "~0").replaceAll("/", "~1")}`;
      const inside = { ...how, secret: how.secret || isSensitiveKey(k) };
      if (!Object.hasOwn(a, k)) out.push({ path: p, to: show(b[k], inside) });
      else if (!Object.hasOwn(b, k)) out.push({ path: p, from: show(a[k], inside) });
      else walk(a[k], b[k], p, inside, out);
    }
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length === b.length) {
      for (const [i, x] of a.entries()) walk(x, b[i], `${path}/${i}`, how, out);
      return;
    }
    // Entries were added or removed: name those, not every entry after them.
    const left = new Map<string, number>();
    for (const x of a) left.set(JSON.stringify(x), (left.get(JSON.stringify(x)) ?? 0) + 1);
    for (const [i, x] of b.entries()) {
      const n = left.get(JSON.stringify(x)) ?? 0;
      if (n > 0) left.set(JSON.stringify(x), n - 1);
      else out.push({ path: `${path}/${i}`, to: show(x, how) });
    }
    for (const [i, x] of a.entries()) {
      const n = left.get(JSON.stringify(x)) ?? 0;
      if (n === 0) continue;
      left.set(JSON.stringify(x), n - 1);
      out.push({ path: `${path}/${i}`, from: show(x, how) });
    }
    return;
  }
  if (
    typeof a === "string" &&
    typeof b === "string" &&
    (a.includes("\n") || b.includes("\n")) &&
    !(how.mask && how.secret)
  ) {
    const [added, removed] = lineChanges(a, b);
    out.push({
      path: path || "/",
      from: `${a.split("\n").length} lines`,
      to: `${b.split("\n").length} lines (+${added} −${removed})`,
    });
    return;
  }
  out.push({ path: path || "/", from: show(a, how), to: show(b, how) });
}

/** IDM stores an encrypted value as {"$crypto": …}; it is written anew on every save. */
function encrypted(v: unknown): boolean {
  return isPlainObject(v) && Object.hasOwn(v, "$crypto");
}

function show(v: unknown, how: How): string {
  if (encrypted(v)) return "<encrypted>";
  if (how.mask && how.secret) {
    const hidden = maskSecret(v);
    return typeof hidden === "string" && hidden !== "" ? hidden : JSON.stringify(hidden);
  }
  if (typeof v === "string") {
    if (v.includes("\n")) return `text, ${v.split("\n").length} lines`;
    return how.mask ? maskText(v) : v;
  }
  const whole = withoutEncrypted(v);
  return JSON.stringify(how.mask ? maskValue(whole) : whole) ?? String(v);
}

/** Encrypted values inside an added or removed object, as for a changed field. */
function withoutEncrypted(v: unknown): unknown {
  if (encrypted(v)) return "<encrypted>";
  if (Array.isArray(v)) return v.map(withoutEncrypted);
  if (!isPlainObject(v)) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withoutEncrypted(x)]));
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
