import { z } from "zod";
import { defineSkill } from "./types";

// Mirrors skills-content/declaration-draft/SKILL.md "Output format", items 1-3.
// Items 1-2 (the declaration and its signature and interpreter/translation
// certification blocks) are the Word document generate_document builds; the
// report carries its id and what the attorney needs to review it, never the
// declaration's text. The SKILL.md bundles no references, scripts or assets.

// The SKILL.md's section order for item 1: "identity/background ->
// chronology -> nexus -> fear -> protection/relocation -> timeliness (if
// relevant)", slashes as underscores.
const DECLARATION_PARTS = [
  "identity_background",
  "chronology",
  "nexus",
  "fear",
  "protection_relocation",
  "timeliness",
] as const;

// The house-style settings the SKILL.md's "Before anything" step reads from
// PRACTICE_PROFILE.md: "declaration tone and format, first-person
// conventions, signature/interpreter blocks", slashes as underscores. A
// setting the tenant's profile leaves unset gets a standard form in the
// draft, so the report names it rather than passing the draft off as house
// style.
const HOUSE_STYLE_SETTINGS = [
  "declaration_tone_and_format",
  "first-person_conventions",
  "signature_interpreter_blocks",
] as const;

const HOUSE_STYLE_LABELS: Record<(typeof HOUSE_STYLE_SETTINGS)[number], string> = {
  declaration_tone_and_format: "declaration tone and format",
  "first-person_conventions": "first-person conventions",
  signature_interpreter_blocks: "signature and interpreter/translation blocks",
};

export const declarationDraftOutputSchema = z.object({
  declaration: z.object({
    generatedDocumentId: z
      .string()
      .describe("document_id returned by generate_document for the final draft; empty if none could be generated"),
    notGeneratedReason: z
      .string()
      .optional()
      .describe("Why no Word document could be generated; only when generatedDocumentId is empty"),
    declarant: z
      .string()
      .describe("Whose declaration this is: the respondent, or a witness and their relationship to the respondent"),
    reliefInPlay: z
      .string()
      .describe(
        "The relief the narrative is organized to cover (asylum, withholding, CAT) and where that came from: a claim-evaluation result, the record, or the attorney's note"
      ),
    houseStyleNotSetInProfile: z
      .array(z.enum(HOUSE_STYLE_SETTINGS))
      .describe(
        "Each house-style setting read from PRACTICE_PROFILE.md that the profile does not set (no such line, or still [PLACEHOLDER]), so the draft follows a standard form for it instead of the firm's; empty only when the profile sets all three"
      ),
    paragraphCount: z.number().int().min(0),
    sectionsInOrder: z.array(
      z.object({
        part: z.enum(DECLARATION_PARTS),
        paragraphs: z.string().describe('Paragraph numbers in the draft, e.g. "7-15"; empty if the draft has none for this part'),
      })
    ),
    factSources: z
      .array(z.string())
      .describe("Where the draft's facts came from: each record document by file name, and the attorney's note if used"),
    consistencyCheckedAgainst: z
      .array(z.string())
      .describe("The I-589, prior statements and intake in the record the draft was cross-checked against, by file name; empty if the record has none"),
  }),
  signatureBlock: z.object({
    included: z.boolean(),
    interpreterTranslationCertification: z
      .enum(["interpreter", "translation"])
      .optional()
      .describe(
        "The certification block the draft carries, where the declarant's language requires one: interpreter (read back through a competent interpreter) or translation (the declarant read it in a language they understand). Omit when none is included."
      ),
    declarantLanguage: z
      .string()
      .optional()
      .describe("The declarant's language as the record shows it; omit if the record does not say"),
  }),
  flagsForTheAttorney: z
    .array(z.string())
    .describe(
      "Every [CLARIFY] item in the draft, every consistency issue with the I-589, prior statements or intake, and every place corroboration should be lined up to match the narrative"
    ),
});
export type DeclarationDraftOutput = z.infer<typeof declarationDraftOutputSchema>;

export const declarationDraft = defineSkill({
  name: "declaration-draft",
  label: "Draft declaration",
  category: "asylum",
  kind: "build",
  description:
    "Drafts the respondent's or a witness's first-person, chronological declaration for an asylum, withholding or CAT case as a Word document, flagging every gap for the attorney.",
  outputSchema: declarationDraftOutputSchema,
  // The flags list is the SKILL.md's whole hand-off to the attorney (every
  // [CLARIFY] gap, consistency issue and corroboration need). A missing
  // document and any house style the profile left unset are added on top,
  // so a run that produced no draft, or a draft in a standard form, is never
  // mistaken for a house-style draft.
  extractEscalationFlags: (output) => {
    const { declaration } = output;
    const unset = declaration.houseStyleNotSetInProfile.map((setting) => HOUSE_STYLE_LABELS[setting]);
    return [
      ...(declaration.generatedDocumentId.trim()
        ? []
        : [
            `No declaration document was generated in this run${
              declaration.notGeneratedReason ? `: ${declaration.notGeneratedReason}` : "."
            }`,
          ]),
      ...(unset.length
        ? [
            `The practice profile does not set the firm's house style for: ${unset.join("; ")}. The draft uses a standard form there; check it against the firm's practice.`,
          ]
        : []),
      ...output.flagsForTheAttorney,
    ];
  },
  tools: ["generate_document", "render_and_qa_docx"],
  maxTokens: 128_000,
  maxIterations: 16,
  needsNote: true,
  notePlaceholder:
    "Case note for Draft declaration (optional): whose declaration (the respondent, or a witness and their relationship), the relief in play or the claim-evaluation result, the declarant's language, whether to revise a draft already on the matter, and any interview facts not in the uploaded documents.",
  applicableCaseTypes: ["asylum_affirmative", "asylum_defensive", "withholding_cat"],
});
