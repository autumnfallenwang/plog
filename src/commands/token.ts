import { ExitCode } from "../core/exit";
import { saJwkEnv } from "../help/shared";
import type { CommandSpec, GroupSpec } from "../help/spec";
import { runDecode, runGet, runValidateToken } from "./token-actions";

const get: CommandSpec = {
  kind: "command",
  path: ["token", "get"],
  summary: "get a service-account access token",
  description:
    "plog signs a JWT with the profile's service-account key and exchanges it at the tenant's AM token endpoint.",
  usage: 'plog token get <name> [--scopes "<scope> <scope> ..."] [-f token|bearer|json]',
  needs: "service account",
  args: [{ name: "name", description: "Profile name (see: plog conn list).", required: true }],
  options: [
    {
      flags: "--scopes <scopes>",
      description: "Scopes to ask for, separated by spaces (or commas); they replace the default.",
      type: "string",
      default: "fr:am:* fr:idm:*",
    },
    {
      flags: "-f, --format <format>",
      description:
        'What to print: the bare token, "Bearer <token>", or JSON with the scopes granted and the expiry.',
      type: "choice",
      choices: ["token", "bearer", "json"],
      default: "token",
    },
  ],
  env: [saJwkEnv],
  examples: [
    { comment: "A token for the AM and IDM APIs (the default scopes)", cmd: "plog token get dev" },
    {
      comment: "Ask for ESV read access too",
      cmd: 'plog token get dev --scopes "fr:am:* fr:idm:* fr:idc:esv:read"',
    },
    {
      comment: "See which scopes were granted and when the token expires",
      cmd: "plog token get dev -f json",
    },
    {
      comment: "Ready for an Authorization header",
      cmd: "plog token get prod -f bearer",
      level: 3,
    },
  ],
  output: {
    stdout:
      '-f token: the bare token and nothing else (for piping); -f bearer: "Bearer <token>"; -f json: one JSON object',
    fields: [
      { name: "access_token", description: "the token" },
      { name: "token_type", description: "Bearer" },
      { name: "scope", description: "the scopes the tenant granted (may be fewer than asked)" },
      { name: "missing_scopes", description: "scopes asked for but not granted" },
      { name: "expires_in", description: "seconds until it expires" },
      { name: "expires_at", description: "when it expires, UTC" },
    ],
  },
  exitCodes: [
    [ExitCode.Done, "printed"],
    [ExitCode.Failure, "other failure"],
    [ExitCode.Usage, "usage: unknown profile, or no service account in it"],
    [ExitCode.Auth, "the tenant refused the service account or a scope"],
    [ExitCode.Api, "the tenant couldn't be reached after retries"],
  ],
  notes: [
    "The token is a credential: pass it straight to the next command; don't paste it into logs or chats.",
    "A scope the service account lacks is refused or left out by the tenant; -f json shows what was granted, and a warning on stderr names any scope left out.",
    "The tenant may encrypt the token (a JWE), and then plog token decode can't read it: -f json gives its scopes and expiry instead.",
    "APIs refuse a token without their scope: 403 with error insufficient_scope, and the WWW-Authenticate header names the scope needed (AM answers 401 instead). Ask for it with --scopes.",
  ],
  seeAlso: ["plog token decode", "plog conn validate", "plog help config"],
  run: runGet,
};

const decode: CommandSpec = {
  kind: "command",
  path: ["token", "decode"],
  summary: "decode a JWT without checking its signature",
  usage: "plog token decode <token>",
  needs: "nothing (works offline on the token you pass)",
  args: [
    {
      name: "token",
      description:
        'The JWT to decode ("Bearer <jwt>" works too), or - to read it from stdin and keep it off the command line.',
      required: true,
    },
  ],
  options: [],
  examples: [
    { comment: "Read a token's header and claims", cmd: "plog token decode <jwt>" },
    {
      comment: "A token copied from an Authorization header",
      cmd: 'plog token decode "Bearer <jwt>"',
    },
    {
      comment: "Read the token from a file or a pipe (- is stdin)",
      cmd: "plog token decode - < ./token.txt",
    },
  ],
  output: {
    stdout: "one JSON object: header, claims, issued_at and expires_at (iat and exp as UTC times)",
  },
  exitCodes: [
    [ExitCode.Done, "decoded"],
    [ExitCode.Failure, "other failure"],
    [ExitCode.Usage, "usage: not a JWT (an encrypted or opaque token, or one cut short)"],
  ],
  notes: [
    "The signature isn't checked: this reads a token, it doesn't prove it's genuine.",
    "An encrypted token (a JWE: five parts) can't be decoded: only its issuer can read it. A tenant may encrypt the access tokens it issues, plog token get's included; for those, plog token get -f json shows the scopes and expiry.",
    "Claims can hold personal data (a user's id or name): don't paste the output into chats or tickets.",
  ],
  seeAlso: ["plog token validate", "plog token get"],
  run: runDecode,
};

const validate: CommandSpec = {
  kind: "command",
  path: ["token", "validate"],
  summary: "check a JWT's structure and expiry",
  usage: "plog token validate <token>",
  needs: "nothing (works offline on the token you pass)",
  args: [
    {
      name: "token",
      description: 'The JWT to check ("Bearer <jwt>" works too), or - to read it from stdin.',
      required: true,
    },
  ],
  options: [],
  examples: [
    { comment: "Is this token well formed and unexpired?", cmd: "plog token validate <jwt>" },
    {
      comment: "A token copied from an Authorization header",
      cmd: 'plog token validate "Bearer <jwt>"',
    },
    {
      comment: "Check a saved token before reusing it (- reads stdin)",
      cmd: "plog token validate - < ./token.txt",
    },
  ],
  output: {
    stdout:
      "one JSON object: valid (true or false), problems (expired, no exp, not yet valid, unsigned), expires_at, seconds_left, issued_at",
  },
  exitCodes: [
    [ExitCode.Done, 'checked: read "valid" (an expired token also exits 0)'],
    [ExitCode.Failure, "other failure"],
    [ExitCode.Usage, "usage: not a JWT (an encrypted or opaque token, or one cut short)"],
  ],
  notes: [
    "The signature isn't checked; expiry uses this machine's clock.",
    "An encrypted token (a JWE) can't be checked here: for one from plog token get, -f json gives its expiry.",
  ],
  seeAlso: ["plog token decode", "plog token get"],
  run: runValidateToken,
};

export const tokenGroup: GroupSpec = {
  kind: "group",
  path: ["token"],
  summary: "service-account access tokens",
  section: "setup",
  children: [get, decode, validate],
  seeAlso: ["plog help config"],
};
