import { z } from "zod";
import { defineSkill } from "./types";

// The report is the whole deliverable: the SKILL.md's "Output format" is a
// work-product report whose item 1 is the exhibit index itself (step 3's
// Index of Documents, keyed to tabs), so there is no generated document and
// no generator tool. The skill organizes the record it is given; it does not
// research (country-conditions-research does), so no web tools either.

// Step 2's elements ("the same elements as claim-evaluation"), named in the
// descriptions below so every item of the report uses one vocabulary.
const STEP_2_ELEMENTS =
  "protected ground, PSG prongs, nexus, persecution/harm, state action, internal relocation, credibility, timeliness";

// One row of item 1's table, in column order. Step 1's inventory (what it
// is, source, date, language, original / copy / needs authentication) is
// carried by these columns: source and original-or-copy in Document.
const exhibitIndexRowSchema = z.object({
  tab: z.string().describe("The tab in the firm's house-style tabbing from the practice profile, e.g. Tab A"),
  document: z
    .string()
    .describe(
      "What it is in one line, its source, and whether the record copy is an original, a copy, or needs authentication. Only what the document itself shows; a matter file the run could not read keeps its NOT REVIEWED or EXCLUDED label, in capitals, with the reason given"
    ),
  date: z.string().describe('The date the document bears, as it appears on it; "undated" if it bears none'),
  elementsSupported: z
    .array(z.string())
    .describe(
      `The elements it supports, from step 2 (${STEP_2_ELEMENTS}); empty when it supports none, which flags it as background or clutter. Also empty for a file marked NOT REVIEWED or EXCLUDED: its elements are unknown, not none`
    ),
  languageTranslationStatus: z
    .string()
    .describe(
      "Its language, and for a foreign-language document whether a full certified English translation with the translator's certificate of competence is in the record"
    ),
});

// What a filing-checklist requirement is cited to. The guardrails require
// deadlines, page limits and service rules to be cited to "the current ICPM
// / court LOP" for attorney confirmation, never asserted from memory; a
// section confirmed on the live manual in this run (fetch_uscis_page,
// justice.gov or uscis.gov) is verified, and its url lets the matter page
// match it against the run's verification log.
const filingAuthoritySchema = z.object({
  citation: z
    .string()
    .describe(
      'The ICPM section, court LOP, Asylum Office source or regulation the requirement rests on; "the current ICPM / court LOP" when no section was confirmed in this run'
    ),
  verified: z.boolean().describe("true only when this run fetched the page that states the requirement"),
  url: z.string().optional().describe("The page it was confirmed on, exactly as fetched; omitted when not fetched"),
});

// One entry of item 6: a step 7 requirement, its deadline when it has one,
// what it is cited to, and the "confirm against ICPM / court LOP" flag.
const filingChecklistItemSchema = z.object({
  item: z
    .string()
    .describe(
      "One mechanical requirement and where the record stands on it: cover page, index of documents, pagination per house style, proof of service on the DHS/ICE Office of the Principal Legal Advisor, the filing deadline for the venue, or another requirement of the filing source of truth"
    ),
  deadline: z
    .string()
    .optional()
    .describe(
      "For a requirement with a deadline: the rule as the cited source states it and, when the hearing or interview date is known, the date it yields. Never a fixed number of days from memory; omitted when the requirement has no deadline"
    ),
  citedTo: z.array(filingAuthoritySchema),
  confirmAgainstIcpmOrCourtLop: z
    .boolean()
    .describe(
      'true for every deadline, page limit, cover-page and service requirement: flagged "confirm against ICPM / court LOP" (for an Asylum Office submission, against current Asylum Office practice) for the attorney'
    ),
});

// Mirrors skills-content/evidence-organizer/SKILL.md "Output format", items 1-6.
// Item 6 also carries the venue the SKILL.md says to confirm before anything
// ("the cover sheet, filing mechanics, and deadlines differ"), the court or
// office whose LOP the deadlines are confirmed against, and step 7's ECAS
// submission steps ("if that integration is enabled").
export const evidenceOrganizerOutputSchema = z.object({
  exhibitIndex: z
    .array(exhibitIndexRowSchema)
    .describe("Every document provided, keyed to its tab (step 3's Index of Documents)"),
  elementToEvidenceMatrix: z
    .array(
      z.object({
        element: z.string().describe(`An element from step 2 (${STEP_2_ELEMENTS}) that applies to this claim`),
        supportingExhibits: z
          .array(z.string())
          .describe("Tabs of the exhibits that support it, as in the exhibit index; empty when none does"),
      })
    )
    .describe("One row per applicable element, including any that no exhibit supports"),
  corroborationGaps: z.array(
    z.object({
      missingItem: z
        .string()
        .describe(
          "An item of the firm's expected corroboration set (practice profile) the record lacks, or an exhibit the documents describe that the record does not contain (expected but not received)"
        ),
      reasonablyAvailable: z
        .boolean()
        .nullable()
        .describe(
          "true: it appears reasonably available (obtain it); false: it should be documented on the record as not reasonably available; null when the record does not show which"
        ),
      action: z.string(),
    })
  ),
  countryConditionsStatus: z.object({
    sourcesPresent: z.array(
      z.object({
        tab: z.string(),
        source: z.string().describe("Title and publisher, as the document states them"),
        date: z.string().describe("Publication date, as the document states it"),
        withinFirmTiers: z
          .boolean()
          .nullable()
          .describe("Whether the publisher is in the practice profile's accepted source tiers; null when the profile sets none"),
        withinRecencyRule: z
          .boolean()
          .nullable()
          .describe("Whether it is within the firm's recency rule; null when the document shows no date"),
      })
    ),
    currency: z
      .string()
      .describe(
        "The recency rule applied (from the practice profile) and its cutoff date, whether core reports (DOS Country Reports, UNHCR, HRW, Amnesty) anchor the packet, and anything stale or thin"
      ),
    recommendedAdditions: z
      .array(z.string())
      .describe(
        "Sources to add, named by publisher and report series; never an edition, date, title or URL not seen in the record. Empty if none"
      ),
    expertDeclaration: z
      .array(z.string())
      .describe("Each issue on which the practice profile expects an expert declaration the record lacks; empty if none"),
  }),
  translationCertificationToDo: z
    .array(z.string())
    .describe(
      "One entry per document still needing a full certified English translation or the translator's certificate of competence: its tab, the document, its language, and what is missing. Empty if none"
    ),
  filingChecklist: z.object({
    venue: z
      .enum(["EOIR_defensive", "USCIS_Asylum_Office_affirmative"])
      .nullable()
      .describe("null when neither the matter, the documents nor the case note establishes it"),
    courtOrOffice: z
      .string()
      .optional()
      .describe("The immigration court or asylum office, when the matter, the documents or the case note names it"),
    items: z.array(filingChecklistItemSchema),
    ecasElectronicSubmissionSteps: z
      .array(z.string())
      .optional()
      .describe("Only when the practice profile shows ECAS electronic filing enabled; omitted otherwise (paper filing checklist)"),
  }),
});
export type EvidenceOrganizerOutput = z.infer<typeof evidenceOrganizerOutputSchema>;

// A matter file this run could not read (prompt.ts lists it as NOT REVIEWED
// or EXCLUDED, and the Document column keeps that label) has no elements
// because nobody read it. Calling it "background or clutter" would
// characterize a document the run never saw, which the guardrails forbid,
// so those rows are told apart by their label. The view keeps its own copy
// of this test so this module (and zod) stays out of the client bundle.
function wasNotReviewed(row: { document: string }): boolean {
  return /\bnot reviewed\b/i.test(row.document) || /\bEXCLUDED\b/.test(row.document);
}

function reasonablyAvailableLabel(value: boolean | null): string {
  if (value === null) return "availability not shown in the record";
  return value ? "reasonably available: obtain it" : "not reasonably available: document that on the record";
}

export const evidenceOrganizer = defineSkill({
  name: "evidence-organizer",
  label: "Build evidence index",
  category: "asylum",
  kind: "build",
  description:
    "Organizes an asylum or EOIR evidentiary record into a tabbed exhibit index with an element-to-evidence matrix, corroboration gaps, a country-conditions currency check, a translation and certification to-do list, and a filing checklist.",
  outputSchema: evidenceOrganizerOutputSchema,
  // The output has no flags item, so the flags are what the SKILL.md tells
  // the attorney to act on, most urgent first: an unconfirmed venue, every
  // deadline and service rule flagged "confirm against ICPM / court LOP",
  // documents still needing translation or certification, the corroboration
  // gaps (REAL ID Act), files the run could not read (to map by hand),
  // elements no exhibit supports, reviewed exhibits that support no element
  // ("flag it"), and stale or missing country conditions and any expected
  // expert declaration ("flag where an expert declaration is expected").
  extractEscalationFlags: (output) => {
    const { filingChecklist, countryConditionsStatus: conditions } = output;
    const notReviewed = output.exhibitIndex.filter(wasNotReviewed);
    return [
      ...new Set([
        ...(filingChecklist.venue === null
          ? [
              "Venue not confirmed (EOIR defensive or USCIS Asylum Office affirmative): the cover sheet, filing mechanics and deadlines depend on it",
            ]
          : []),
        ...filingChecklist.items
          .filter((i) => i.confirmAgainstIcpmOrCourtLop)
          .map((i) => `Confirm against ICPM / court LOP: ${i.item}${i.deadline ? ` (deadline: ${i.deadline})` : ""}`),
        ...output.translationCertificationToDo.map((t) => `Translation or certification still needed: ${t}`),
        ...output.corroborationGaps.map(
          (g) => `Corroboration gap: ${g.missingItem} (${reasonablyAvailableLabel(g.reasonablyAvailable)}): ${g.action}`
        ),
        ...notReviewed.map((r) => `${r.tab} was not reviewed in this run (${r.document}): map it to elements by hand`),
        ...output.elementToEvidenceMatrix
          .filter((e) => e.supportingExhibits.length === 0)
          .map(
            (e) =>
              `No exhibit supports: ${e.element}${notReviewed.length > 0 ? " (among the documents reviewed in this run)" : ""}`
          ),
        ...output.exhibitIndex
          .filter((r) => r.elementsSupported.length === 0 && !wasNotReviewed(r))
          .map((r) => `${r.tab} (${r.document}) supports no element: background or clutter`),
        ...(conditions.sourcesPresent.length === 0 ? ["No country-conditions sources in the record"] : []),
        ...conditions.sourcesPresent
          .filter((s) => s.withinRecencyRule === false)
          .map((s) => `Stale country-conditions source: ${s.tab}, ${s.source}, dated ${s.date}`),
        ...conditions.expertDeclaration.map((e) => `Expert declaration expected: ${e}`),
      ]),
    ];
  },
  // "Before anything" requires deadlines, cover-page and service rules to be
  // verified against the current manual: the ICPM lives on justice.gov
  // and Asylum Office practice on uscis.gov, both reachable by
  // fetch_uscis_page, which logs every page it reads. Report-only otherwise,
  // so the default maxTokens and maxIterations.
  tools: ["fetch_uscis_page"],
  needsNote: true,
  notePlaceholder:
    "Case note for Build evidence index (optional): the venue (Immigration Court or Asylum Office) and which court or office, the next hearing or interview date and type, any filing deadline the court has set, and any exhibits you expect that are not uploaded yet.",
  applicableCaseTypes: ["asylum_affirmative", "asylum_defensive", "withholding_cat"],
});
