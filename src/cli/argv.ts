import { UsageError } from "../core/exit";
import type { SharedValues } from "../core/io";
import type { HelpLevel } from "../help/render";

export interface Preprocessed {
  /** 0: no help asked for. */
  helpLevel: 0 | HelpLevel;
  json: boolean;
  version: boolean;
  shared: SharedValues;
  /** Everything else, in order, for the command to parse. */
  rest: string[];
}

const HELP_FLAGS: Record<string, HelpLevel> = {
  "-h": 1,
  "--help": 1,
  "-hh": 2,
  "--help-more": 2,
  "-hhh": 3,
  "--help-all": 3,
};

/**
 * Takes the shared options (ADR 0019) and the help flags out of argv, wherever they appear,
 * so commands only parse their own options. Stops at `--`.
 */
export function preprocess(argv: readonly string[]): Preprocessed {
  const out: Preprocessed = {
    helpLevel: 0,
    json: false,
    version: false,
    shared: { verbose: false, home: undefined },
    rest: [],
  };
  let jsonAt = -1;
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i] as string;
    if (tok === "--") {
      out.rest.push(...argv.slice(i));
      break;
    }
    const level = HELP_FLAGS[tok];
    if (level !== undefined) {
      out.helpLevel = Math.max(out.helpLevel, level) as HelpLevel;
    } else if (tok === "--json") {
      out.json = true;
      jsonAt = out.rest.length;
    } else if (tok === "--version") {
      out.version = true;
    } else if (tok === "-v" || tok === "--verbose") {
      out.shared.verbose = true;
    } else if (tok === "--home" || tok.startsWith("--home=")) {
      const value = tok === "--home" ? argv[++i] : tok.slice("--home=".length);
      if (!value || value.startsWith("-")) {
        throw new UsageError({
          message: "--home needs a folder.",
          why: "It says where plog keeps its profiles, noise list and source cache.",
          tries: ["plog conn list --home ./ci-home"],
        });
      }
      if (out.shared.home !== undefined) {
        throw new UsageError({
          message: "--home is given twice.",
          why: "plog has one folder at a time, and won't drop the other one without saying so.",
          tries: [out.shared.home, value].map((v) => `plog conn list --home ${v}`),
        });
      }
      out.shared.home = value;
    } else {
      out.rest.push(tok);
    }
  }
  // --json only means something next to a help flag; otherwise the command sees it (and rejects it).
  if (out.json && out.helpLevel === 0) {
    out.json = false;
    out.rest.splice(jsonAt, 0, "--json");
  }
  return out;
}

/**
 * Splits a command line the way a POSIX shell would for the simple cases our examples use:
 * quotes, backslashes, and stopping at `|`, `<`, `>`, `&&`, `||` or `;` written as separate words.
 */
export function splitCommandLine(line: string): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (quote) {
      if (ch === quote) quote = undefined;
      else if (ch === "\\" && quote === '"' && i + 1 < line.length) word += line[++i];
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
    } else if (ch === "\\" && i + 1 < line.length) {
      word += line[++i];
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (quote) throw new Error(`unclosed quote in: ${line}`);
  if (inWord) words.push(word);
  const stop = words.findIndex((w) => ["|", "<", ">", ">>", "&&", "||", ";"].includes(w));
  return stop === -1 ? words : words.slice(0, stop);
}
