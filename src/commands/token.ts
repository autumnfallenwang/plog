import { ExitCode } from "../core/exit";
import { saJwkEnv } from "../help/shared";
import type { CommandSpec, GroupSpec } from "../help/spec";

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
      description: "Scopes to ask for, separated by spaces; they replace the default.",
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
    "A scope the service account lacks is refused or left out by the tenant; -f json shows what was granted.",
  ],
  seeAlso: ["plog token decode", "plog conn validate", "plog help config"],
  milestone: "M3",
};

const decode: CommandSpec = {
  kind: "command",
  path: ["token", "decode"],
  summary: "decode a JWT without checking its signature",
  usage: "plog token decode <token>",
  needs: "nothing (works offline on the token you pass)",
  args: [{ name: "token", description: "The JWT to decode.", required: true }],
  options: [],
  examples: [
    { comment: "Read a token's header and claims", cmd: "plog token decode <jwt>" },
    {
      comment: "Decode a fresh token: which scopes, which subject",
      cmd: 'plog token decode "$(plog token get dev)"',
    },
    { comment: "Decode a token kept in a variable", cmd: 'plog token decode "$TOKEN"' },
  ],
  output: { stdout: "one JSON object: header, claims, and exp and iat as UTC times" },
  exitCodes: [
    [ExitCode.Done, "decoded"],
    [ExitCode.Failure, "other failure"],
    [ExitCode.Usage, "usage: not a JWT"],
  ],
  notes: ["The signature isn't checked: this reads a token, it doesn't prove it's genuine."],
  seeAlso: ["plog token validate", "plog token get"],
  milestone: "M3",
};

const validate: CommandSpec = {
  kind: "command",
  path: ["token", "validate"],
  summary: "check a JWT's structure and expiry",
  usage: "plog token validate <token>",
  needs: "nothing (works offline on the token you pass)",
  args: [{ name: "token", description: "The JWT to check.", required: true }],
  options: [],
  examples: [
    { comment: "Is this token well formed and unexpired?", cmd: "plog token validate <jwt>" },
    { comment: "Check a fresh token", cmd: 'plog token validate "$(plog token get dev)"' },
    { comment: "Check a saved token before reusing it", cmd: 'plog token validate "$TOKEN"' },
  ],
  output: {
    stdout: "one JSON object: valid (true or false), problems, expires_at, seconds_left",
  },
  exitCodes: [
    [ExitCode.Done, 'checked: read "valid" (an expired token also exits 0)'],
    [ExitCode.Failure, "other failure"],
    [ExitCode.Usage, "usage: not a JWT"],
  ],
  notes: ["The signature isn't checked; expiry uses this machine's clock."],
  seeAlso: ["plog token decode", "plog token get"],
  milestone: "M3",
};

export const tokenGroup: GroupSpec = {
  kind: "group",
  path: ["token"],
  summary: "service-account access tokens",
  section: "setup",
  children: [get, decode, validate],
  seeAlso: ["plog help config"],
};
