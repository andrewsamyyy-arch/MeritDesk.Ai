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

// Matches the JSON shape skills-content/i130-expedite-build/assets/make_expedite_letter.py
// expects on stdin (its spec.json). This is the input_schema for the
// generate_docx tool, not a submit_report schema — kept here so both the
// tool definition and the generator script's contract stay in one place.
export const i130ExpediteLetterSpecSchema = z.object({
  letter_date: z.string(),
  fax: z.string().optional(),
  email: z.string().optional(),
  body_alignment: z.enum(["justify", "left"]).optional(),
  recipient: z.array(z.string()),
  re_heading: z.string(),
  re_lines: z.array(z.string()),
  salutation: z.string().optional(),
  body: z.array(z.string()),
  exhibits: z.array(z.string()).optional(),
  body_after_exhibits: z.array(z.string()).optional(),
  closing: z.string().optional(),
  signer: z.string().optional(),
  enclosures: z.array(z.string()).optional(),
});
export type I130ExpediteLetterSpec = z.infer<typeof i130ExpediteLetterSpecSchema>;

// Mirrors SKILL.md "SECTION 7. DELIVERABLES".
export const i130ExpediteBuildOutputSchema = z.object({
  caseSnapshot: z.object({
    petitionerName: z.string(),
    beneficiaryName: z.string(),
    receiptNumber: z.string(),
    officeHoldingCase: z.string(),
    screenResults: z.object({
      isReceipted: z.boolean(),
      withinPostedProcessingTime: z.boolean().nullable(),
      urgencyFlowsFromDelay: z.boolean(),
      inRemovalOrDetainedOrFinalOrder: z.boolean(),
    }),
  }),
  attorneyQuestionList: z.array(z.string()),
  groundDetermination: z.object({
    primaryGround: z.string(),
    secondaryGround: z.string().optional(),
    operativeFacts: z.array(z.object({ fact: z.string(), sourceDocument: z.string() })),
    whatApprovalUnlocks: z.string(),
    honestWeakness: z.string(),
  }),
  verificationLog: z.array(
    z.object({
      item: z.string(),
      confirmed: z.boolean(),
      sourceUrl: z.string().optional(),
      dateConfirmed: z.string().optional(),
    })
  ),
  generatedLetterDocumentId: z
    .string()
    .describe("The document_id returned by generate_docx for the final letter"),
  exhibitIndex: z.array(
    z.object({
      exhibitLetter: z.string(),
      document: z.string(),
      provesWhat: z.string(),
      supportsSentence: z.string(),
      originalOrCopy: z.enum(["original", "copy"]),
      translationStatus: z.string(),
    })
  ),
  evidenceGapList: z.array(
    z.object({
      missingDocument: z.string(),
      whoObtains: z.string(),
      howLong: z.string(),
      weakerWithout: z.string(),
    })
  ),
  submissionPlan: z.object({
    channel: z.string(),
    why: z.string(),
    filingChecklist: z.array(z.string()),
  }),
  calendarItems: z.array(z.object({ date: z.string().optional(), description: z.string() })),
  qaReport: z.object({
    blocking: z.array(z.string()),
    serious: z.array(z.string()),
    polish: z.array(z.string()),
  }),
});
export type I130ExpediteBuildOutput = z.infer<typeof i130ExpediteBuildOutputSchema>;

export const SKILL_SCHEMAS = {
  "claim-evaluation": claimEvaluationOutputSchema,
  "packet-review": packetReviewOutputSchema,
  "i130-expedite-build": i130ExpediteBuildOutputSchema,
} as const;

export type SupportedSkillName = keyof typeof SKILL_SCHEMAS;
