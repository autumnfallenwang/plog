/**
 * The single programs of the release page (ADR 0031): plog with its skill inside, built by
 * scripts/release.ts. A test checks that no file of the skill is missing here.
 */
import commands from "../skills/plog/references/commands.md" with { type: "text" };
import filters from "../skills/plog/references/filters.md" with { type: "text" };
import facts from "../skills/plog/references/paic-facts.md" with { type: "text" };
import recipes from "../skills/plog/references/recipes.md" with { type: "text" };
import skill from "../skills/plog/SKILL.md" with { type: "text" };
import { carrySkill } from "./core/skill";

carrySkill({
  "SKILL.md": skill,
  "references/commands.md": commands,
  "references/filters.md": filters,
  "references/paic-facts.md": facts,
  "references/recipes.md": recipes,
});
await import("./cli");
