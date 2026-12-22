import { ExitCode, PlogError, UsageError } from "../core/exit";
import { type Io, printCompact, printJson } from "../core/io";
import {
  AGENTS,
  type Agent,
  ALL_AGENTS,
  type Bundle,
  bundledSkill,
  clear,
  compareVersions,
  type Found,
  inspect,
  installedSkills,
  linkSkill,
  real,
  realPlace,
  removeEmptyParents,
  type Scope,
  shownDir,
  skillDir,
  writeSkill,
} from "../core/skill";
import type { RunContext } from "../help/spec";
import { VERSION } from "../version";

/** plog skill install, uninstall, list and show (ADR 0013, ADR 0026). */

interface Place {
  agent: Agent;
  dir: string;
  found: Found;
  /** Another place of this run that is the same folder, or that this one links to. */
  same?: Agent;
}

type Action = "installed" | "updated" | "unchanged" | "linked" | "removed" | "absent";

interface Step {
  place: Place;
  action: Action;
  from?: string;
  /** Where a link leads. */
  to?: string;
  run?: () => void;
}

interface Choice {
  scope: Scope;
  agents: Agent[];
  force: boolean;
  /** What the user chose, for a suggested command: ` --for claude`, ` --global`. */
  forFlag: string;
  flags: string;
}

function choice(ctx: RunContext): Choice {
  const picked = (ctx.opts.for as Agent | "both" | undefined) ?? "both";
  const scope: Scope = ctx.opts.global ? "global" : "project";
  const forFlag = picked === "both" ? "" : ` --for ${picked}`;
  return {
    scope,
    agents: picked === "both" ? ALL_AGENTS : [picked],
    force: Boolean(ctx.opts.force),
    forFlag,
    flags: `${forFlag}${scope === "global" ? " --global" : ""}`,
  };
}

function look(io: Io, dir: string): Found {
  try {
    return inspect(dir);
  } catch (e) {
    throw new PlogError(ExitCode.Failure, {
      message: `can't look at ${shownDir(io, dir)} (${(e as NodeJS.ErrnoException).code ?? e}).`,
      why: "Nothing was changed.",
    });
  }
}

function places(io: Io, { agents, scope }: Choice): Place[] {
  const list: Place[] = [];
  for (const agent of agents) {
    const dir = skillDir(io, agent, scope);
    const found = look(io, dir);
    const self = realPlace(dir);
    const to = found.kind === "link" ? realPlace(found.to) : undefined;
    const other = list.find((p) => realPlace(p.dir) === self);
    list.push({ agent, dir, found, ...(other ? { same: other.agent } : {}) });
    // A link to the other agent's place follows it (Claude Code's comes first, so look both ways).
    const target = to
      ? agents.find((a) => a !== agent && realPlace(skillDir(io, a, scope)) === to)
      : undefined;
    if (target) (list.at(-1) as Place).same = target;
  }
  return list;
}

/** Nothing is written or removed when one place can't be: the user decides first. */
function refuse(io: Io, place: Place, command: string, why: string, tries: string[]): never {
  throw new UsageError({
    message: `${command}: ${shownDir(io, place.dir)} ${why}`,
    why: "Nothing was changed.",
    tries,
  });
}

function carryOut(io: Io, steps: readonly Step[]): void {
  const done: string[] = [];
  for (const { place, action, run } of steps) {
    try {
      run?.();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? String(e);
      throw new PlogError(ExitCode.Failure, {
        message: `can't change ${shownDir(io, place.dir)} (${code}).`,
        why: done.length ? `Done before that: ${done.join(", ")}.` : "Nothing was changed.",
      });
    }
    if (run) done.push(`${shownDir(io, place.dir)} ${action}`);
  }
}

function report(io: Io, steps: readonly Step[]) {
  return steps.map(({ place, action, from, to }) => ({
    agent: place.agent,
    action,
    dir: shownDir(io, place.dir),
    ...(from ? { from } : {}),
    ...(to ? { to: shownDir(io, to) } : {}),
  }));
}

/* ---------- install ---------- */

export async function runInstall(ctx: RunContext): Promise<ExitCode> {
  const { io } = ctx;
  const c = choice(ctx);
  const link = Boolean(ctx.opts.link);
  if (link && c.scope !== "global") {
    throw new UsageError({
      message: "--link needs --global.",
      why: "It links to the plog package on this machine, which others who use the project don't have.",
      tries: ["plog skill install --global --link", "plog skill install"],
    });
  }
  const bundle = bundledSkill();
  const folder = link ? needFolder(bundle, "--link", "plog skill install --global") : undefined;
  const steps = places(io, c).map((p) => planInstall(io, p, c, bundle, folder));
  carryOut(io, steps);

  const warnings = c.scope === "project" ? hiddenBy(io, c, bundle) : [];
  printJson(io, {
    command: "skill install",
    version: VERSION,
    scope: c.scope,
    skills: report(io, steps),
    warnings,
    ...(warnings.length ? { next: ["plog skill install --global"] } : {}),
  });
  return ExitCode.Done;
}

/** The skill's own folder, which a single program doesn't have. */
function needFolder(bundle: Bundle, option: string, instead: string): string {
  if (bundle.dir !== undefined) return bundle.dir;
  throw new UsageError({
    message: `${option} needs plog from npm.`,
    why: "This plog is a single program that carries the skill inside, so there is no folder to point to.",
    tries: [instead],
  });
}

/** With `link`, a folder: the place becomes a link to it. */
function planInstall(io: Io, place: Place, c: Choice, bundle: Bundle, link?: string): Step {
  const { dir, found } = place;
  const command = "plog skill install";
  const write = link ? () => linkSkill(dir, link) : () => writeSkill(dir, new Map(bundle.files));
  const forced = `${command}${c.flags}${link ? " --link" : ""} --force`;

  const done: Pick<Step, "action" | "to"> = link
    ? { action: "linked", to: link }
    : { action: found.kind === "skill" ? "updated" : "installed" };

  if (place.same) return { place, action: "linked", to: skillDir(io, place.same, c.scope) };
  switch (found.kind) {
    case "absent":
      return { place, ...done, run: write };
    case "link":
      if (bundle.dir && real(found.to) === real(bundle.dir))
        return { place, action: "linked", to: found.to };
      if (c.force) return { place, ...done, run: write };
      return refuse(io, place, command, `is a link to ${shownDir(io, found.to)}.`, [forced]);
    case "other":
      return refuse(io, place, command, "isn't plog's skill, so plog leaves it alone.", []);
    case "skill": {
      if (!link && found.digest === bundle.digest && !found.edited) {
        return { place, action: "unchanged" };
      }
      if (!c.force && found.edited) {
        return refuse(io, place, command, "was edited; an update would lose that.", [forced]);
      }
      if (!c.force && compareVersions(found.version, VERSION) > 0) {
        return refuse(
          io,
          place,
          command,
          `is from plog ${found.version}, newer than this ${VERSION}. Upgrade plog, or put the older skill there.`,
          [forced],
        );
      }
      return { place, ...done, from: found.version, run: write };
    }
  }
}

/** Claude Code uses the home folder's copy when both have one (ADR 0026). */
function hiddenBy(io: Io, c: Choice, bundle: Bundle) {
  if (!c.agents.includes("claude")) return [];
  const home = skillDir(io, "claude", "global");
  if (realPlace(home) === realPlace(skillDir(io, "claude", "project"))) return [];
  const found = installedSkills({ cwd: io.homedir, homedir: io.homedir }).find(
    (s) => s.agent === "claude",
  );
  if (!found || found.digest === bundle.digest) return [];
  return [
    {
      code: "global_copy_wins",
      message: `${AGENTS.claude.label} uses the skill in ${shownDir(io, home)} (plog ${found.version}) instead of this one, because it prefers the home folder.`,
    },
  ];
}

/* ---------- uninstall ---------- */

export async function runUninstall(ctx: RunContext): Promise<ExitCode> {
  const { io } = ctx;
  const c = choice(ctx);
  const steps = places(io, c).map((p) => planUninstall(io, p, c));
  carryOut(io, steps);

  // Nothing here: say where there is one.
  const left = steps.every((s) => s.action === "absent")
    ? installedSkills(io).filter((s) => c.agents.includes(s.agent) && s.scope !== c.scope)
    : [];
  const other = c.scope === "project" ? " --global" : "";
  printJson(io, {
    command: "skill uninstall",
    scope: c.scope,
    skills: report(io, steps),
    ...(left.length
      ? {
          elsewhere: left.map((s) => shownDir(io, s.dir)),
          next: [`plog skill uninstall${c.forFlag}${other}`],
        }
      : {}),
  });
  return ExitCode.Done;
}

function planUninstall(io: Io, place: Place, c: Choice): Step {
  const { dir, found } = place;
  const command = "plog skill uninstall";
  const run = () => {
    clear(dir);
    if (c.scope === "project" && io.cwd !== io.homedir) removeEmptyParents(dir);
  };
  switch (found.kind) {
    case "absent":
      return { place, action: "absent" };
    case "link":
      if (found.ours) return { place, action: "removed", run };
      return refuse(
        io,
        place,
        command,
        `is a link to ${shownDir(io, found.to)}, which isn't plog's skill.`,
        [`rm ${shownDir(io, dir)}`],
      );
    case "other":
      return refuse(io, place, command, "isn't plog's skill, so plog leaves it alone.", []);
    case "skill":
      if (found.edited && !c.force) {
        return refuse(io, place, command, "was edited; removing it would lose that.", [
          `${command}${c.flags} --force`,
        ]);
      }
      return { place, action: "removed", from: found.version, run };
  }
}

/* ---------- list ---------- */

type Status = "current" | "older" | "newer" | "edited" | "not_plog" | "absent" | "unreadable";

function statusOf(dir: string, bundle: Bundle): { version?: string; status: Status; to?: string } {
  try {
    const found = inspect(dir);
    if (found.kind === "link") {
      const target = real(found.to);
      return { ...statusOf(target, bundle), to: found.to };
    }
    if (found.kind === "absent") return { status: "absent" };
    if (found.kind === "other") return { status: "not_plog" };
    const { version, digest, edited } = found;
    if (edited) return { version, status: "edited" };
    if (digest === bundle.digest) return { version, status: "current" };
    return { version, status: compareVersions(version, VERSION) > 0 ? "newer" : "older" };
  } catch {
    return { status: "unreadable" };
  }
}

export async function runList(ctx: RunContext): Promise<ExitCode> {
  const { io } = ctx;
  const bundle = bundledSkill();
  // In the home folder itself, the two scopes are the same places.
  const scopes: Scope[] = io.cwd === io.homedir ? ["global"] : ["project", "global"];
  const rows = scopes.flatMap((scope) =>
    ALL_AGENTS.map((agent) => {
      const dir = skillDir(io, agent, scope);
      return { agent, scope, dir, ...statusOf(dir, bundle) };
    }),
  );
  const next = scopes.flatMap((scope) => {
    // A link is updated where it leads, which is a row of its own or somebody else's.
    const older = rows.filter((r) => r.scope === scope && r.status === "older" && !r.to);
    if (older.length === 0) return [];
    const only = older.length === 1 ? ` --for ${older[0]?.agent}` : "";
    return [`plog skill install${only}${scope === "global" ? " --global" : ""}`];
  });
  if (rows.every((r) => r.status === "absent")) next.push("plog skill install");
  printCompact(io, {
    command: "skill list",
    version: VERSION,
    skills: rows.map(({ agent, scope, dir, version, status, to }) => ({
      agent,
      scope,
      dir: shownDir(io, dir),
      version: version ?? null,
      status,
      ...(to ? { to: shownDir(io, to) } : {}),
    })),
    ...(next.length ? { next } : {}),
  });
  return ExitCode.Done;
}

/* ---------- show ---------- */

export async function runShow(ctx: RunContext): Promise<ExitCode> {
  const bundle = bundledSkill();
  ctx.io.out(
    ctx.opts.path
      ? `${needFolder(bundle, "--path", "plog skill show")}\n`
      : (bundle.files.get("SKILL.md") as string),
  );
  return ExitCode.Done;
}
