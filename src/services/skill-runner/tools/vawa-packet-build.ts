import "server-only";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { withTenantContext } from "@/db/client";
import { documents } from "@/db/schema";
import { createGeneratedDocument, getMatterDocument } from "@/lib/documents/service";
import { detectFileKind } from "@/lib/documents/file-kind";
import { getObjectBytes } from "@/lib/s3";
import { execUntrusted, readToolOutput } from "@/services/sandbox/untrusted-exec";
import { cleanupWorkDir, DOCX_TEMPLATES_DIR, rasterizePdfPages } from "@/services/docx-generator/generate";
import { toJsonSchemaObject } from "../json-schema";
import { createQaGateSkillTool } from "./companion-skills";
// Types only: tools.ts imports this module for its registry.
import type { SkillTool, ToolExecutionContext } from "../tools";

/**
 * vawa-packet-build's tools beyond the shared ones.
 *
 * list_pdf_form_fields and fill_pdf_form (tool keys list_pdf_form_fields_vawa
 * and fill_pdf_form_vawa; packet-build and i90-packet-build have their own
 * form fillers with other input contracts under other keys) are
 * SKILL.md Section 6, "an answer table and a filled PDF" for each of Forms
 * I-360, I-485 and I-765: "Use the pdf skill to fill the form." They run
 * src/services/docx-generator/templates/vawa-packet-build/pdf_form.py
 * (pypdf) sandboxed, on a blank fillable PDF that is already on the matter
 * and passed the malware scan, read at its scanned version. Section 6.1's
 * first source ("Ask the attorney for the current blank fillable PDF") is
 * the only one: a blank form fetched from uscis.gov in the run would reach
 * the matter without a malware scan, so without an uploaded blank the model
 * delivers the answer table and says the PDF fill is pending (Section 6.1's
 * own fallback). The fill logic is not VAWA-specific, but the descriptions
 * the model sees are written for this skill's Section 6.
 *
 * load_qa_gate_skill_vawa_packet_review and load_qa_gate_skill_orthography_check
 * are Section 4 Step 10, "Run the vawa-packet-review skill over the assembled
 * packet ... Then run orthography-check over the cover letter and
 * declaration": createQaGateSkillTool (tools/companion-skills.ts)
 * returns each skill's seeded instructions so the model runs the gate in
 * this run and puts its reports in the build's own report.
 */

const SCRIPT_PATH = path.join(DOCX_TEMPLATES_DIR, "vawa-packet-build", "pdf_form.py");
const FORM_FILE = "form.pdf";
const FIELDS_FILE = "fields.json";
const VALUES_FILE = "values.json";
const FILLED_FILE = "filled.pdf";
const REPORT_FILE = "report.json";
const PDF_MIME = "application/pdf";
// USCIS forms run to a few MB; anything near this is not a blank form.
const MAX_FORM_PDF_BYTES = 25 * 1024 * 1024;
const FIELDS_TIMEOUT_MS = 120_000;
const FILL_TIMEOUT_MS = 180_000;
// One listing's share of the conversation: an I-485 has several hundred
// fields. A longer listing is cut at a field and the model asks for the rest
// by page. The cap guards one call; what keeps the three forms' listings
// small (they stay in every later request) is the compact line format below.
const MAX_LISTING_CHARS = 150_000;
// A USCIS tooltip opens with the Part and item and often ends with what
// distinguishes a check box ("Select Yes"); the question text between them
// is already in the answer table. Longer tooltips keep both ends.
const MAX_TOOLTIP_CHARS = 150;
const TOOLTIP_HEAD_CHARS = 100;
const TOOLTIP_TAIL_CHARS = 40;
// JSON around the tool result in every later request, on top of the text.
const RESULT_JSON_OVERHEAD_BYTES = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// SKILL.md Hard Rule 8: plain ASCII in every deliverable. Line breaks only
// for multi-line fields (the script checks which those are).
const NON_ASCII = /[^\x20-\x7E\n]/;
// Section 6.2: a field with no supporting fact is left blank, its flag stays
// in the answer table; a bracketed drafting flag never goes on the form.
const DRAFTING_FLAG = /\[\s*(CLARIFY|CONFIRM|ATTORNEY|VERIFY)\b/i;

const formDocumentField = z
  .string()
  .min(1)
  .max(300)
  .describe("The blank fillable form on this matter: its document id, or its file name exactly as its label shows it");

const listPdfFormFieldsInputSchema = z.object({
  form_document: formDocumentField,
  first_page: z.number().int().min(1).optional().describe("First page whose fields to list (default 1)"),
  last_page: z.number().int().min(1).optional().describe("Last page whose fields to list (default: the last page)"),
});

const fillPdfFormInputSchema = z.object({
  form_document: formDocumentField,
  file_name: z
    .string()
    .min(1)
    .max(120)
    .describe("File name for the filled copy in the matter's documents, e.g. \"Form I-360 - DRAFT.pdf\". Letters, digits, spaces, and . _ - ( ) only."),
  values: z
    .array(
      z.object({
        field: z.string().min(1).max(500).describe("The full field name, exactly as list_pdf_form_fields returned it"),
        value: z
          .string()
          .max(2_000)
          .describe("Text: the exact text. Check box or radio: one of the field's states, or Off. Choice: one of its options."),
      })
    )
    .min(1)
    .max(3_000),
});

// What `pdf_form.py fields` writes.
const fieldListingSchema = z.object({
  pages: z.number(),
  encrypted: z.boolean(),
  acroform: z.boolean(),
  xfa: z.boolean(),
  edition_text: z.string().nullable(),
  fields: z.array(
    z.object({
      name: z.string(),
      type: z.string(),
      pages: z.array(z.number()),
      tooltip: z.string().nullable(),
      max_length: z.number().nullable(),
      states: z.array(z.string()),
      options: z.array(z.object({ export: z.string(), display: z.string() })),
      editable_choice: z.boolean(),
      multiline: z.boolean(),
      comb: z.boolean(),
      read_only: z.boolean(),
      required: z.boolean(),
      signature_field: z.boolean(),
      value: z.string(),
    })
  ),
});
type FieldListing = z.infer<typeof fieldListingSchema>;
type ListedField = FieldListing["fields"][number];

// What `pdf_form.py fill` writes.
const fillReportSchema = z.union([
  z.object({ ok: z.literal(false), problems: z.array(z.string()) }),
  z.object({
    ok: z.literal(true),
    filled: z.number(),
    pages: z.number(),
    fields_total: z.number(),
    text_fields_left_blank: z.number(),
    warnings: z.array(z.string()),
  }),
]);

type MatterDocument = {
  id: string;
  fileName: string;
  mimeType: string | null;
  malwareScanStatus: string;
  s3Bucket: string;
  s3Key: string;
  s3VersionId: string | null;
  version: number;
  createdAt: Date;
};

/**
 * One of this matter's documents, named by id or by file name (the run's
 * document labels show file names, not ids). Returns an error the model can
 * act on instead of throwing.
 */
async function findMatterDocument(reference: string, ctx: ToolExecutionContext): Promise<MatterDocument | string> {
  // The label quotes the file name; take it with or without the quotes.
  const ref = reference.trim().replace(/^"(.*)"$/, "$1").trim();
  if (UUID.test(ref)) {
    const doc = await getMatterDocument(ctx.tenantId, ctx.matterId, ref);
    return doc ?? `No document with id ${ref} is on this matter.`;
  }
  const rows: MatterDocument[] = await withTenantContext(ctx.tenantId, (tx) =>
    tx
      .select({
        id: documents.id,
        fileName: documents.fileName,
        mimeType: documents.mimeType,
        malwareScanStatus: documents.malwareScanStatus,
        s3Bucket: documents.s3Bucket,
        s3Key: documents.s3Key,
        s3VersionId: documents.s3VersionId,
        version: documents.version,
        createdAt: documents.createdAt,
      })
      .from(documents)
      .where(
        and(eq(documents.tenantId, ctx.tenantId), eq(documents.matterId, ctx.matterId), eq(documents.fileName, ref))
      )
      .orderBy(desc(documents.createdAt))
  );
  if (rows.length === 0) {
    return `No document named "${ref}" is on this matter. Give the file name exactly as the document's label shows it, or the document's id.`;
  }
  const clean = rows.filter((r) => r.malwareScanStatus === "clean");
  if (clean.length === 1) return clean[0];
  if (clean.length === 0) return rows[0]; // refused below, with its scan status
  return (
    `Several documents on this matter are named "${ref}": ` +
    clean.map((r) => `id ${r.id} (version ${r.version}, uploaded ${r.createdAt.toISOString().slice(0, 10)})`).join("; ") +
    ". Call again with the id of the one to use."
  );
}

/** The blank form: a matter PDF that passed the malware scan, read at its scanned version. */
async function loadFormPdf(reference: string, ctx: ToolExecutionContext): Promise<{ doc: MatterDocument; bytes: Buffer } | string> {
  const doc = await findMatterDocument(reference, ctx);
  if (typeof doc === "string") return doc;
  if (doc.malwareScanStatus !== "clean") {
    return `"${doc.fileName}" has not passed the malware scan (status: ${doc.malwareScanStatus}), so it cannot be used. Only documents that scanned clean are read.`;
  }
  const byName = detectFileKind({ mimeType: doc.mimeType, fileName: doc.fileName });
  if (byName.kind !== "pdf" && byName.kind !== "other") {
    return `"${doc.fileName}" is not a PDF. Only a fillable PDF form can be listed or filled.`;
  }
  let bytes: Buffer;
  try {
    // The version the malware scan read, never bytes written to the key since.
    bytes = await getObjectBytes({
      bucket: doc.s3Bucket,
      key: doc.s3Key,
      versionId: doc.s3VersionId,
      maxBytes: MAX_FORM_PDF_BYTES,
    });
  } catch (err) {
    return `Could not read "${doc.fileName}": ${err instanceof Error ? err.message : String(err)}`;
  }
  if (detectFileKind({ bytes, mimeType: doc.mimeType, fileName: doc.fileName }).kind !== "pdf") {
    return `"${doc.fileName}" is not a PDF by its content. Only a fillable PDF form can be listed or filled.`;
  }
  return { doc, bytes };
}

function describeExecError(err: unknown): string {
  if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
    return "required binary not found on PATH (python3 with pypdf, and pdftoppm, must be installed on the worker image)";
  }
  if (err instanceof Error) {
    const withOutput = err as Error & { stderr?: string; stdout?: string };
    const output = withOutput.stderr?.trim() || withOutput.stdout?.trim() || err.message;
    // Windows ships a "python3" that only opens the Microsoft Store.
    if (/Python was not found/i.test(output)) {
      return "python3 is not installed on this machine (only the Windows Store alias is); forms are filled on the worker image";
    }
    // The script's own error ends its output; keep the end.
    return output.length > 2000 ? `...${output.slice(-2000)}` : output;
  }
  return String(err);
}

/**
 * The model's file name made safe for the documents list and the S3 key it
 * becomes part of: printable ASCII letters, digits, spaces and . _ - ( ) only,
 * always ending in .pdf.
 */
function safePdfFileName(raw: string): string {
  const base = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\.pdf$/i, "")
    .replace(/[^A-Za-z0-9 ._()-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+|[\s.]+$/g, "")
    .slice(0, 100)
    .trim();
  return `${base || "Filled Form"}.pdf`;
}

/** Removes everything in workDir except the page images render_and_qa_docx reads later. */
async function removeAllButPageImages(workDir: string): Promise<void> {
  for (const entry of await fs.readdir(workDir)) {
    if (!/^page.*\.jpg$/.test(entry)) await fs.rm(path.join(workDir, entry), { recursive: true, force: true });
  }
}

function shortTooltip(tooltip: string | null): string {
  const text = (tooltip ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= MAX_TOOLTIP_CHARS) return text;
  return `${text.slice(0, TOOLTIP_HEAD_CHARS).trimEnd()} ... ${text.slice(-TOOLTIP_TAIL_CHARS).trimStart()}`;
}

/**
 * Buttons, read-only fields and fields of no fillable type are refused by
 * the script, so the listing only counts them. Signature fields stay listed,
 * so the model sees where the signer's fields are.
 */
function isListed(field: ListedField): boolean {
  return field.signature_field || (field.type !== "pushbutton" && field.type !== "unknown" && !field.read_only);
}

/**
 * One listing line: page | type | name | tooltip | limits and current value.
 * `optionLists` maps an option list already printed to the field it was
 * printed for, so a repeated list (a state or country dropdown on every
 * address) is named instead of printed again.
 */
function formatField(field: ListedField, optionLists: Map<string, string>): string {
  const limits: string[] = [];
  if (field.signature_field) limits.push("signature: left for the signer");
  if (field.max_length !== null) limits.push(`max ${field.max_length}${field.comb ? " (comb)" : ""}`);
  if (field.multiline) limits.push("multi-line");
  if (field.states.length > 0) limits.push(`states: ${field.states.join(", ")}`);
  if (field.options.length > 0) {
    const options = field.options
      .map((o) => (o.display && o.display !== o.export ? `${o.export} (${o.display})` : o.export))
      .join("; ");
    const label = `options${field.editable_choice ? " (or any text)" : ""}`;
    const first = optionLists.get(options);
    if (first) {
      limits.push(`${label}: same as ${first}`);
    } else {
      optionLists.set(options, field.name);
      limits.push(`${label}: ${options}`);
    }
  }
  if (field.required) limits.push("required");
  if (field.value) limits.push(`current value: ${field.value}`);
  const pages = field.pages.join(",");
  return `p${pages} | ${field.type} | ${field.name} | ${shortTooltip(field.tooltip)} | ${limits.join("; ")}`;
}

async function executeListPdfFormFields(input: unknown, ctx: ToolExecutionContext) {
  const parsed = listPdfFormFieldsInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      content: `Input validation failed: ${parsed.error.message}. Call list_pdf_form_fields again with corrected input.`,
      isError: true,
    };
  }
  const form = await loadFormPdf(parsed.data.form_document, ctx);
  if (typeof form === "string") return { content: form, isError: true };

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "pdfform-"));
  let listing: FieldListing;
  try {
    await fs.writeFile(path.join(workDir, FORM_FILE), form.bytes);
    try {
      await execUntrusted("python3", [SCRIPT_PATH, "fields", FORM_FILE, FIELDS_FILE], {
        workDir,
        timeoutMs: FIELDS_TIMEOUT_MS,
      });
    } catch (err) {
      return { content: `Could not read the form fields of "${form.doc.fileName}": ${describeExecError(err)}`, isError: true };
    }
    const raw = fieldListingSchema.safeParse(JSON.parse(await readToolOutput(path.join(workDir, FIELDS_FILE), "utf-8")));
    if (!raw.success) {
      return { content: `pdf_form.py fields wrote an unexpected listing: ${raw.error.message}`, isError: true };
    }
    listing = raw.data;
  } finally {
    await cleanupWorkDir(workDir);
  }

  const first = parsed.data.first_page ?? 1;
  const last = Math.min(parsed.data.last_page ?? listing.pages, listing.pages);
  if (first > listing.pages) {
    return { content: `"${form.doc.fileName}" has ${listing.pages} page(s); first_page ${first} is past the end.`, isError: true };
  }
  if (last < first) return { content: "last_page is before first_page.", isError: true };

  const header = [
    `"${form.doc.fileName}" (document_id ${form.doc.id}): ${listing.pages} page(s), ${listing.fields.length} field(s) with a widget on a page.`,
    listing.edition_text
      ? `Edition printed on the form: "${listing.edition_text}" (read from the page text; confirm on uscis.gov that it is the current edition).`
      : "No edition line could be read from the page text; read the edition from the form's footer.",
  ];
  if (!listing.acroform || listing.fields.length === 0) {
    header.push(
      "This PDF has no fillable AcroForm fields (a flattened, scanned or XFA-only form), so it cannot be filled here: deliver the answer table and say the PDF fill is pending a fillable blank form."
    );
    return { content: header.join("\n") };
  }
  if (listing.xfa) {
    header.push("The form also carries XFA data; the filled copy drops it so every viewer shows the filled values.");
  }
  if (listing.encrypted) {
    header.push("The form is encrypted with an empty open password; the filled copy is saved unencrypted.");
  }
  const inRange = listing.fields.filter((f) => f.pages.some((p) => p >= first && p <= last));
  const listed = inRange.filter(isListed);
  const notListed = inRange.length - listed.length;
  header.push(
    `Fields on pages ${first}-${last}, one per line (pages | type | field name to pass to fill_pdf_form | tooltip, long ones shortened in the middle | limits):`
  );

  const lines: string[] = [];
  const optionLists = new Map<string, string>();
  let length = header.join("\n").length;
  let cutAt: ListedField | null = null;
  for (const field of listed) {
    const line = formatField(field, optionLists);
    if (length + line.length + 1 > MAX_LISTING_CHARS) {
      cutAt = field;
      break;
    }
    lines.push(line);
    length += line.length + 1;
  }
  const footer: string[] = [];
  if (cutAt) {
    const resume = Math.min(...cutAt.pages.filter((p) => p >= first));
    footer.push(
      `The listing stopped before ${cutAt.name} to keep the conversation small; call list_pdf_form_fields again with first_page ${resume} for the rest.`
    );
  }
  if (notListed > 0) {
    footer.push(`${notListed} button, read-only or other unfillable field(s) on these pages are not listed.`);
  }
  footer.push(
    "Signature and date-of-signature fields are listed for reference only: fill_pdf_form refuses them (they are completed when the person signs).",
    "This listing stays in the conversation for the rest of the run: do not list this form again except to continue a cut listing."
  );
  const content = [...header, ...lines, ...footer].join("\n");

  // The listing stays in every later request of the run.
  const cost = JSON.stringify(content).length + RESULT_JSON_OVERHEAD_BYTES;
  if (ctx.requestBytes.used + cost > ctx.requestBytes.limit) {
    return {
      content:
        "The field listing does not fit: the conversation is too close to the API's request size limit. " +
        "List a narrower page range, or deliver the answer table and say the PDF fill is pending.",
      isError: true,
    };
  }
  ctx.requestBytes.used += cost;
  return { content };
}

/** Checks the values that need no knowledge of the form; the script checks the rest. */
function valueProblems(values: { field: string; value: string }[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const { field, value } of values) {
    if (seen.has(field)) problems.push(`${field}: given more than once`);
    seen.add(field);
    if (DRAFTING_FLAG.test(value)) {
      problems.push(
        `${field}: carries a bracketed drafting flag; leave the field out of values (blank) and keep the flag in the answer table (SKILL.md Section 6.2)`
      );
    } else if (NON_ASCII.test(value)) {
      problems.push(`${field}: contains a character outside plain ASCII (Hard Rule 8); write it in plain ASCII`);
    }
  }
  return problems;
}

async function executeFillPdfForm(input: unknown, ctx: ToolExecutionContext) {
  const parsed = fillPdfFormInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      content: `Input validation failed: ${parsed.error.message}. Call fill_pdf_form again with corrected input.`,
      isError: true,
    };
  }
  const { form_document, file_name, values } = parsed.data;
  const early = valueProblems(values);
  if (early.length > 0) {
    return { content: `Nothing was filled. Fix these values and call fill_pdf_form again:\n- ${early.join("\n- ")}`, isError: true };
  }
  const form = await loadFormPdf(form_document, ctx);
  if (typeof form === "string") return { content: form, isError: true };

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "pdffill-"));
  let keepWorkDir = false;
  try {
    await fs.writeFile(path.join(workDir, FORM_FILE), form.bytes);
    await fs.writeFile(path.join(workDir, VALUES_FILE), JSON.stringify(values), "utf-8");
    try {
      await execUntrusted("python3", [SCRIPT_PATH, "fill", FORM_FILE, VALUES_FILE, FILLED_FILE, REPORT_FILE], {
        workDir,
        timeoutMs: FILL_TIMEOUT_MS,
      });
    } catch (err) {
      return { content: `Could not fill "${form.doc.fileName}": ${describeExecError(err)}`, isError: true };
    }
    const report = fillReportSchema.safeParse(JSON.parse(await readToolOutput(path.join(workDir, REPORT_FILE), "utf-8")));
    if (!report.success) {
      return { content: `pdf_form.py fill wrote an unexpected report: ${report.error.message}`, isError: true };
    }
    if (!report.data.ok) {
      return {
        content: `Nothing was filled: ${report.data.problems.length} value(s) were refused. Fix them and call fill_pdf_form again with every value:\n- ${report.data.problems.join("\n- ")}`,
        isError: true,
      };
    }
    const filled = report.data;

    const pdfPath = path.join(workDir, FILLED_FILE);
    const pdfBytes = await readToolOutput(pdfPath);
    let pageImagePaths: string[];
    try {
      pageImagePaths = await rasterizePdfPages(workDir, pdfPath);
    } catch (err) {
      return { content: err instanceof Error ? err.message : String(err), isError: true };
    }
    // The blank form, the values and the script's files are not kept; the
    // page images are, for render_and_qa_docx.
    await removeAllButPageImages(workDir);

    const fileName = safePdfFileName(file_name);
    const row = await createGeneratedDocument({
      tenantId: ctx.tenantId,
      matterId: ctx.matterId,
      fileName,
      contentType: PDF_MIME,
      body: pdfBytes,
      uploadedBy: ctx.requestedBy,
      type: "generated_draft",
    });
    // From here on the work directory belongs to the stored document's
    // entry, and cleanupGeneratedDocuments removes it at the end of the run.
    ctx.generatedDocuments.set(row.id, { documentRowId: row.id, pageImagePaths, workDir, origin: "generated" });
    keepWorkDir = true;

    return {
      content: [
        `Filled "${form.doc.fileName}": document_id ${row.id}, saved as "${fileName}" (${filled.pages} page(s)). ${filled.filled} field(s) filled of ${filled.fields_total}; ${filled.text_fields_left_blank} fillable text or choice field(s) left blank.`,
        ...filled.warnings,
        "Call render_and_qa_docx with this document_id, and first_page / last_page for the pages you need to check against the answer table (page images are limited per run, and the declaration, the cover letter and the other forms need theirs); blank fields stay marked for follow-up in the answer table.",
        "Each fill_pdf_form call saves a new document: refill only to fix a problem, and report only the final document_id.",
      ].join("\n"),
    };
  } finally {
    if (!keepWorkDir) await cleanupWorkDir(workDir);
  }
}

/** Tool key list_pdf_form_fields_vawa; the model sees it as list_pdf_form_fields. */
export const listVawaPdfFormFieldsTool: SkillTool = {
  definition: {
    name: "list_pdf_form_fields",
    description:
      "List the fillable fields of a blank fillable PDF form that is on this matter (the current I-360, I-485 or I-765 the attorney uploaded), for SKILL.md Section 6. " +
      "Input: form_document, the document's id or its file name exactly as its label shows it (only PDFs that passed the malware scan), and optionally first_page / last_page. " +
      "Returns the page count, the edition printed on the form when it can be read from the page text, and one line per fillable or signature field: its page(s), type (text, checkbox, radio, choice, signature), the full field name fill_pdf_form takes, its tooltip (usually the Part and item number; long ones shortened in the middle), and its limits (maximum length, check box or radio states, choice options). " +
      "The listing stays in the conversation for the rest of the run, which still has to reach the Step 10 QA gates: list each form once, after its answer table is drafted, and use first_page / last_page only to continue a cut listing. " +
      "Only documents on the matter can be listed: a blank form cannot be downloaded into the run. If the current blank form is not on the matter, deliver the answer table and say the PDF fill is pending the current blank form.",
    input_schema: toJsonSchemaObject(listPdfFormFieldsInputSchema) as Anthropic.Tool.InputSchema,
  },
  execute: executeListPdfFormFields,
};

/** Tool key fill_pdf_form_vawa; the model sees it as fill_pdf_form. */
export const fillVawaPdfFormTool: SkillTool = {
  definition: {
    name: "fill_pdf_form",
    description:
      "Fill a blank fillable PDF form on this matter from your answer table and save the filled copy to the matter's documents (SKILL.md Section 6.2). " +
      "Input: form_document (as for list_pdf_form_fields), file_name for the filled copy, and values: one { field, value } per field you fill, using the full field names list_pdf_form_fields returned. " +
      "Text: the exact text, within the field's maximum length (for a comb field such as an A-number, only the characters the boxes take). Check box or radio: one of the field's states, or Off. Choice: one of its options. " +
      "Fill only from facts in the record. A field with no supporting fact stays out of values (blank) and its [CLARIFY WITH CLIENT] flag stays in the answer table: a value carrying a bracketed flag is refused, as are characters outside plain ASCII, signature and date-of-signature fields (completed when the person signs), read-only fields and names the form does not have. " +
      "Every value is checked before anything is written; if any is refused, nothing is saved and the result lists every problem. " +
      "The filled copy keeps its fields editable and drops the form's XFA data so every viewer shows the values. Returns a document_id: call render_and_qa_docx with it to look at the filled pages. Each call saves a new document; report only the final document_id.",
    input_schema: toJsonSchemaObject(fillPdfFormInputSchema) as Anthropic.Tool.InputSchema,
  },
  execute: executeFillPdfForm,
};

/**
 * Section 4 Step 10's first QA gate: loads vawa-packet-review.
 * Tool key load_qa_gate_skill_vawa_packet_review; the model sees it as
 * load_vawa_packet_review_skill.
 */
export const loadVawaPacketReviewTool: SkillTool = createQaGateSkillTool({
  toolName: "load_vawa_packet_review_skill",
  companionSkill: "vawa-packet-review",
  description:
    "Load the firm's vawa-packet-review skill: the QA gate SKILL.md Section 4 Step 10 says to run over the assembled packet (\"Run the vawa-packet-review skill over the assembled packet and hand the attorney that report with the packet\"). " +
    "Call it once, after the declaration, affidavit templates, cover letter and forms are built and you have checked their pages. " +
    "Step 10 is required, so keep room in the run for it: fetch, list and render only what the build needs. " +
    "It returns that skill's instructions. Review the packet under them, as that skill's reviewer, put its report in vawaPacketReviewAndOrthographyCheckReports.vawaPacketReviewReport, and set vawaPacketReviewSkillLoaded to true. " +
    "If the run ends before the review is done, omit vawaPacketReviewReport (never fill it with a verdict no review reached) and say why in qaGateNotes. Takes no input.",
  unavailableInstruction:
    "Review the packet yourself against SKILL.md Sections 3, 6.5 and 8, put the result in vawaPacketReviewAndOrthographyCheckReports.vawaPacketReviewReport, set vawaPacketReviewSkillLoaded to false, " +
    "and say in qaGateNotes that the vawa-packet-review skill itself could not be loaded and must be run separately on this matter.",
  runNotes: [
    "You are now the independent reviewer this skill hands its packet to. Apply the instructions below to the packet assembled in this run, in that skill's posture: look for defects, not for confirmation of the build.",
    "The packet is what this run built plus the matter documents in the first message: the declaration, affidavit templates, cover letter and memo as passed to generate_document and shown by render_and_qa_docx, the filled forms as passed to fill_pdf_form (the answer tables where a PDF is pending), and the exhibits on the matter. Anything not built or not provided is missing, never assumed.",
    "Its Section 1 run-time verification is the verification already done in this run: rely on the pages fetched in this run, fetch only what was not checked, and mark the rest [ATTORNEY: VERIFY].",
    "Review the packet as it will be delivered. If you change a document after this review (for example to apply the orthography-check fixes), re-check the changed parts under the review's steps before reporting, so the report describes the documents the attorney opens.",
    "Put the review's report in vawaPacketReviewAndOrthographyCheckReports.vawaPacketReviewReport, item for item: its SECTION 4 items 1 to 12, then its escalation flags. Every BLOCKER and MATERIAL item it lists also goes on your master action checklist. The app prints the work-product header.",
    "Its text was written for the same firm as your own skill text, and the FIRM IDENTITY section in your instructions applies to it in the same way.",
  ],
});

/**
 * Section 4 Step 10's second QA gate: loads orthography-check.
 * Tool key load_qa_gate_skill_orthography_check; the model sees it as
 * load_orthography_check_skill.
 */
export const loadOrthographyCheckTool: SkillTool = createQaGateSkillTool({
  toolName: "load_orthography_check_skill",
  companionSkill: "orthography-check",
  description:
    "Load the firm's orthography-check skill: SKILL.md Section 4 Step 10's second pass (\"Then run orthography-check over the cover letter and declaration\"). " +
    "Call it once, after the cover letter and the declaration are generated. It returns that skill's instructions and references. " +
    "Check both documents under them, put one report per document in vawaPacketReviewAndOrthographyCheckReports.orthographyCheckReports, and set orthographyCheckSkillLoaded to true. Takes no input.",
  unavailableInstruction:
    "Run the pass yourself over the cover letter and the declaration for name spellings, pronouns carried over from another client, and duplicated sentences (SKILL.md Sections 5.5, 9.2 and 9.7 item 10), " +
    "report it in orthographyCheckReports, set orthographyCheckSkillLoaded to false, and say in qaGateNotes that the orthography-check skill itself could not be loaded and must be run separately on both documents.",
  runNotes: [
    "Check the cover letter and the declaration generated in this run: their text is what you passed to generate_document, and their pages are what render_and_qa_docx showed.",
    "Its corrected copy is the same document generated again with generate_document with only the certain fixes applied; what it flags stays as written. Report the regenerated document's id as the final declaration or cover letter id, after checking its pages with render_and_qa_docx.",
    "Put one report per document in vawaPacketReviewAndOrthographyCheckReports.orthographyCheckReports, following its Report structure: summary, fixed, flagged for your decision, name and term consistency, document-wide notes. Say so briefly where a category had no issues. No separate report file is delivered.",
    "Its references/file-handling.md describes desktop file handling; in this run the only file operations are generate_document and render_and_qa_docx.",
  ],
});
