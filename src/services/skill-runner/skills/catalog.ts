import { SKILL_MODULES, type SupportedSkillName } from "./index";
import type { SkillCategory, SkillKind } from "./types";
import type { MatterCaseType } from "@/lib/matters/case-types";

/**
 * The plain-data view of the registry the matter page needs to draw its
 * skill buttons: no schemas, no functions, so it serializes across the
 * Server -> Client Component boundary. The matter page (a Server Component)
 * builds this and passes it to SkillRunPanel as a prop; client code should
 * import only the SkillCatalogEntry *type* from here, so zod and the skill
 * schemas stay out of the browser bundle. Client-safe either way: nothing
 * here imports server-only code.
 */
export type SkillCatalogEntry = {
  name: SupportedSkillName;
  label: string;
  category: SkillCategory;
  kind: SkillKind;
  description: string;
  needsNote: boolean;
  notePlaceholder: string | null;
  applicableCaseTypes: MatterCaseType[] | null;
};

export function getSkillCatalog(): SkillCatalogEntry[] {
  return SKILL_MODULES.map((skill) => ({
    name: skill.name,
    label: skill.label,
    category: skill.category,
    kind: skill.kind,
    description: skill.description,
    needsNote: skill.needsNote ?? false,
    notePlaceholder: skill.notePlaceholder ?? null,
    applicableCaseTypes: skill.applicableCaseTypes ? [...skill.applicableCaseTypes] : null,
  }));
}
