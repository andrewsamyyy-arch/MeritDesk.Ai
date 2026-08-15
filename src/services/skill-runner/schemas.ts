import { z } from "zod";

// These mirror each skill's own "Output format" / "Report format" section
// verbatim (see skills-content/<name>/SKILL.md) — the schema is derived
// from what the skill already specifies, not invented separately, so the
// model's forced tool call and the skill's own instructions stay in sync.

export const claimEvaluationOutputSchema = z.object({
  caseSnapshot: z.object({
    respondent: z.string(),
    country: z.string(),
    reliefEvaluated: z.array(z.enum(["asylum", "withholding", "cat"])),
    postureApplied: z.enum(["aggressive", "standard", "conservative"]),
    keyDates: z.object({
      entryDate: z.string().optional(),
      ntaDate: z.string().optional(),
      oneYearClockDate: z.string().optional(),
      nextHearingDate: z.string().optional(),
    }),
  }),
  elementScorecard: z.array(
    z.object({
      element: z.string(),
      rating: z.enum(["GREEN", "YELLOW", "RED"]),
      basis: z.string(),
      whatWouldStrengthen: z.string(),
      authorityAnchor: z.string(),
    })
  ),
  barsAndEscalationFlags: z.array(
    z.object({
      flag: z.string(),
      detail: z.string(),
    })
  ),
  readsOfTheRecord: z.array(z.string()),
  optionsForAttorney: z.array(
    z.object({
      relief: z.string(),
      framing: z.string(),
    })
  ),
});
export type ClaimEvaluationOutput = z.infer<typeof claimEvaluationOutputSchema>;

export const packetReviewOutputSchema = z.object({
  packetSnapshot: z.object({
    respondent: z.string(),
    country: z.string(),
    relief: z.array(z.string()),
    venueOrCircuit: z.string(),
    documentsReviewed: z.array(z.string()),
    documentsNotProvided: z.array(z.string()),
  }),
  blockingIssues: z.array(z.string()),
  i589Findings: z.array(
    z.object({
      part: z.string(),
      issue: z.string(),
      location: z.string(),
      recommendedEdit: z.string(),
    })
  ),
  declarationFindings: z.object({
    elementCoverage: z.array(
      z.object({
        element: z.string(),
        coverage: z.enum(["covered", "thin", "missing"]),
      })
    ),
    nexusRead: z.string(),
    credibilityRisks: z.array(z.string()),
    strengtheningSuggestions: z.array(z.string()),
  }),
  nexusAndLegalAlignment: z.array(
    z.object({
      element: z.string(),
      alignment: z.enum(["aligned", "thin"]),
      notes: z.string(),
    })
  ),
  consistencyLog: z.array(
    z.object({
      discrepancy: z.string(),
      whereItAppears: z.string(),
    })
  ),
  caseLawToReview: z.array(
    z.object({
      citation: z.string(),
      why: z.string(),
      verified: z.boolean(),
    })
  ),
  escalationFlags: z.array(z.string()),
  prioritizedEditChecklist: z.array(
    z.object({
      priority: z.enum(["blocking", "strongly_recommended", "optional"]),
      item: z.string(),
    })
  ),
});
export type PacketReviewOutput = z.infer<typeof packetReviewOutputSchema>;

export const SKILL_SCHEMAS = {
  "claim-evaluation": claimEvaluationOutputSchema,
  "packet-review": packetReviewOutputSchema,
} as const;

export type SupportedSkillName = keyof typeof SKILL_SCHEMAS;
