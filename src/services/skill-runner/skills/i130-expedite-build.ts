import { z } from "zod";
import { defineSkill } from "./types";

// Matches the JSON shape skills-content/i130-expedite-build/assets/make_expedite_letter.py
// expects on stdin (its spec.json). This is the input_schema for the
// generate_docx tool (tool key generate_docx_i130 in tools.ts), not a
// submit_report schema; it lives here so the skill's generator contract
// and its report schema stay in one file.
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

// Mirrors skills-content/i130-expedite-build/SKILL.md "SECTION 7. DELIVERABLES",
// items 1-10 (item 5, the letter itself, is the generated document's id).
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

export const i130ExpediteBuild = defineSkill({
  name: "i130-expedite-build",
  label: "Build I-130 expedite request",
  category: "uscis",
  kind: "build",
  description:
    "Builds an I-130 expedite request letter with the exhibit index, gap list and filing checklist.",
  outputSchema: i130ExpediteBuildOutputSchema,
  extractEscalationFlags: (output) => output.qaReport.blocking,
  tools: ["fetch_uscis_page", "generate_docx_i130", "render_and_qa_docx"],
  needsNote: true,
  notePlaceholder:
    "Case note for I-130 expedite build (optional): the I-797C receipt details, what's urgent, and in your own words why. Everything else comes from uploaded documents.",
  applicableCaseTypes: ["i130"],
});
