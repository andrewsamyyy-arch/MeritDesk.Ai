import { z } from "zod";

// Mirrors the sections walked by the `cold-start-interview` skill
// (see claude-skills-export/cold-start-interview/SKILL.md) — this is the
// app's structured equivalent of PRACTICE_PROFILE.md, the file every one of
// the firm's 27 skills reads before doing anything.

export const postureEnum = z.enum(["aggressive", "standard", "conservative"]);

export const practiceProfileSchema = z.object({
  firm: z.object({
    name: z.string(),
    practiceSetting: z.string(), // e.g. "solo practitioner", "small firm", "clinic"
    primaryCourts: z.array(z.string()), // EOIR immigration courts
    primaryAsylumOffice: z.string().optional(),
    caseloadMix: z.string(), // free text, e.g. "70% defensive asylum, 20% affirmative, 10% cancellation"
    description: z.string(), // one line on what drives most of the work
  }),
  usage: z.object({
    role: z.enum(["attorney", "accredited_representative", "paralegal", "legal_assistant"]),
    supervisingAttorney: z.string().optional(),
  }),
  integrations: z.array(
    z.object({
      name: z.string(),
      status: z.enum(["connected", "not_connected", "error"]),
      fallback: z.string().optional(),
    })
  ),
  riskPosture: z.array(
    z.object({
      caseType: z.string(), // e.g. "asylum_affirmative", "asylum_defensive", "withholding_cat", "cancellation"
      posture: postureEnum,
      notes: z.string().optional(),
    })
  ),
  evidenceStandards: z.object({
    nexusShowing: z.string(),
    psgConservativeness: z.enum(["standard", "conservative"]),
    persecutionThreshold: z.string(),
    countryConditionsSources: z.array(z.string()),
    countryConditionsRecencyYears: z.number().int().positive(),
    corroborationSet: z.array(z.string()),
    credibilityPractice: z.string(),
    oneYearBarHandling: z.string(),
  }),
  houseStyle: z.object({
    declarationTone: z.string(),
    briefTone: z.string(),
    tabbingConvention: z.string(),
    indexFormat: z.string(),
    headingStyle: z.string(),
    pagination: z.string(),
    expertDeclarationTemplatePath: z.string().optional(),
    workProductHeader: z.string(),
  }),
  escalationRules: z.array(
    z.object({
      decision: z.string(), // e.g. "Criminal bar analysis"
      whoDecides: z.string(), // e.g. "Supervising attorney only"
      alwaysEscalate: z.boolean(),
    })
  ),
  caseTypesInScope: z.array(
    z.object({
      caseType: z.string(),
      status: z.enum(["active", "planned", "not_offered"]),
    })
  ),
  matterWorkspaces: z.object({
    enabled: z.boolean(),
    crossMatterContext: z.boolean(),
  }),
});

export type PracticeProfile = z.infer<typeof practiceProfileSchema>;

const PLACEHOLDER = "[PLACEHOLDER]";

/**
 * A profile with every field marked as an open placeholder — the starting
 * point for cold-start-interview-style onboarding. Never invent a firm's
 * answers; leave fields as placeholders until the firm actually confirms
 * them (matches the skill's own guardrail).
 */
export function emptyPracticeProfile(): PracticeProfile {
  return {
    firm: {
      name: PLACEHOLDER,
      practiceSetting: PLACEHOLDER,
      primaryCourts: [],
      primaryAsylumOffice: undefined,
      caseloadMix: PLACEHOLDER,
      description: PLACEHOLDER,
    },
    usage: {
      role: "paralegal",
      supervisingAttorney: undefined,
    },
    integrations: [],
    riskPosture: [
      { caseType: "asylum_affirmative", posture: "standard", notes: PLACEHOLDER },
      { caseType: "asylum_defensive", posture: "standard", notes: PLACEHOLDER },
      { caseType: "withholding_cat", posture: "standard", notes: PLACEHOLDER },
      { caseType: "cancellation", posture: "standard", notes: PLACEHOLDER },
    ],
    evidenceStandards: {
      nexusShowing: PLACEHOLDER,
      psgConservativeness: "standard",
      persecutionThreshold: PLACEHOLDER,
      countryConditionsSources: ["U.S. State Dept", "UNHCR", "Human Rights Watch", "Amnesty International"],
      countryConditionsRecencyYears: 5,
      corroborationSet: [],
      credibilityPractice: PLACEHOLDER,
      oneYearBarHandling: PLACEHOLDER,
    },
    houseStyle: {
      declarationTone: PLACEHOLDER,
      briefTone: PLACEHOLDER,
      tabbingConvention: PLACEHOLDER,
      indexFormat: PLACEHOLDER,
      headingStyle: PLACEHOLDER,
      pagination: PLACEHOLDER,
      expertDeclarationTemplatePath: undefined,
      workProductHeader: "PRIVILEGED & CONFIDENTIAL — ATTORNEY WORK PRODUCT — PREPARED AT THE DIRECTION OF COUNSEL",
    },
    escalationRules: [
      { decision: "Criminal bar analysis", whoDecides: "Supervising attorney (or crim-imm counsel)", alwaysEscalate: true },
      { decision: "Relief strategy", whoDecides: "Supervising attorney", alwaysEscalate: true },
      { decision: "NTA pleadings", whoDecides: "Supervising attorney", alwaysEscalate: true },
    ],
    caseTypesInScope: [
      { caseType: "asylum_affirmative", status: "active" },
      { caseType: "asylum_defensive", status: "active" },
      { caseType: "withholding_cat", status: "active" },
      { caseType: "cancellation", status: "planned" },
      { caseType: "vawa", status: "planned" },
      { caseType: "i130", status: "planned" },
      { caseType: "i90", status: "planned" },
    ],
    matterWorkspaces: {
      enabled: true,
      crossMatterContext: false,
    },
  };
}
