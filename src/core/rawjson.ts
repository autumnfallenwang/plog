/**
 * The exact text of each element of a top-level JSON array field, as the tenant sent it, so the
 * events files hold the original bytes rather than a re-serialisation (which would turn "\u003c"
 * into "<", 1.50 into 1.5, and round integers past 2^53). Only formatting whitespace outside
 * strings is removed, and only if an element spans lines, so each event stays on one line.
 * Returns undefined if the text isn't an object with that array; callers then fall back.
 */
export function rawArrayElements(text: string, field: string): string[] | undefined {
  let i = space(text, 0);
  if (text[i] !== "{") return undefined;
  i = space(text, i + 1);
  while (i < text.length && text[i] !== "}") {
    if (text[i] !== '"') return undefined;
    const keyEnd = stringEnd(text, i);
    if (keyEnd < 0) return undefined;
    let name: unknown;
    try {
      name = JSON.parse(text.slice(i, keyEnd));
    } catch {
      return undefined;
    }
    i = space(text, keyEnd);
    if (text[i] !== ":") return undefined;
    i = space(text, i + 1);
    if (name === field) return text[i] === "[" ? elements(text, i) : undefined;
    const end = valueEnd(text, i);
    if (end < 0) return undefined;
    i = space(text, end);
    if (text[i] === ",") i = space(text, i + 1);
  }
  return undefined;
}

function elements(text: string, open: number): string[] | undefined {
  const out: string[] = [];
  let i = space(text, open + 1);
  if (text[i] === "]") return out;
  for (;;) {
    const end = valueEnd(text, i);
    if (end < 0) return undefined;
    out.push(oneLine(text.slice(i, end)));
    i = space(text, end);
    if (text[i] === "]") return out;
    if (text[i] !== ",") return undefined;
    i = space(text, i + 1);
  }
}

function space(text: string, i: number): number {
  while (i < text.length && " \t\r\n".includes(text[i] as string)) i++;
  return i;
}

/** Index just past the string starting at i (a quote), or -1. */
function stringEnd(text: string, i: number): number {
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];
    if (c === "\\") j++;
    else if (c === '"') return j + 1;
  }
  return -1;
}

/** Index just past the value starting at i, or -1. */
function valueEnd(text: string, i: number): number {
  const c = text[i];
  if (c === '"') return stringEnd(text, i);
  if (c === "{" || c === "[") {
    let depth = 0;
    for (let j = i; j < text.length; j++) {
      const d = text[j];
      if (d === '"') {
        j = stringEnd(text, j) - 1;
        if (j < 0) return -1;
      } else if (d === "{" || d === "[") depth++;
      else if (d === "}" || d === "]") {
        depth--;
        if (depth === 0) return j + 1;
      }
    }
    return -1;
  }
  let j = i;
  while (j < text.length && !",}] \t\r\n".includes(text[j] as string)) j++;
  return j > i ? j : -1;
}

/** Removes whitespace outside strings when an element spans lines (JSON strings can't). */
function oneLine(raw: string): string {
  if (!/[\r\n]/.test(raw)) return raw;
  let out = "";
  for (let j = 0; j < raw.length; j++) {
    const c = raw[j] as string;
    if (c === '"') {
      const end = stringEnd(raw, j);
      out += raw.slice(j, end);
      j = end - 1;
    } else if (!" \t\r\n".includes(c)) out += c;
  }
  return out;
}
