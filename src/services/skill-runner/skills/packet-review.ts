import { z } from "zod";
import { defineSkill } from "./types";

// Mirrors skills-content/packet-review/SKILL.md "Report format", items 1-9.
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

export const packetReview = defineSkill({
  name: "packet-review",
  label: "Run packet review",
  category: "asylum",
  kind: "review",
  description: "Reviews an assembled asylum packet (I-589, declaration, exhibits) before filing.",
  outputSchema: packetReviewOutputSchema,
  extractEscalationFlags: (output) => output.escalationFlags,
  tools: [],
  applicableCaseTypes: ["asylum_affirmative", "asylum_defensive", "withholding_cat"],
});
