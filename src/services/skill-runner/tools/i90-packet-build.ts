import "server-only";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { withTenantContext } from "@/db/client";
import { documents } from "@/db/schema";
import { createGeneratedDocument, getMatterDocument } from "@/lib/documents/service";
import { looksLikePdf } from "@/lib/documents/file-kind";
import {
  defaultSigner,
  type FirmIdentitySnapshot,
  type FirmIdentitySnapshotAttorney,
} from "@/lib/firm-identity/schema";
import { getObjectBytes } from "@/lib/s3";
import { execUntrusted, readToolOutput, UntrustedToolSandboxError } from "@/services/sandbox/untrusted-exec";
import { cleanupWorkDir, DOCX_TEMPLATES_DIR, rasterizePdfPages } from "@/services/docx-generator/generate";
import { toJsonSchemaObject } from "../json-schema";
import {
  i90FormFillInputSchema,
  i90FormFillSpecSchema,
  type I90FormFillInput,
  type I90FormFillSpec,
  type I90FormFirmValue,
  type I90PacketForm,
} from "../skills/i90-packet-build";
// Types only: tools.ts imports this module for its registry.
import type { SkillTool, ToolExecutionContext } from "../tools";
import type { VerificationLogEntry } from "../verification-log";
import { createQaGateSkillTool } from "./companion-skills";

/**
 * i90-packet-build's form filler, exposed to the model as fill_uscis_form_pdf:
 * SECTION 7 items 5 and 6, the filled Form I-90 and Form G-28, from the
 * official fillable PDFs. It stands in for "fill the fillable PDF from the
 * table" (SECTION 5), which the desktop skill does with a PDF library, around
 * src/services/docx-generator/templates/i90-packet-build/fill_uscis_form.py.
 *
 * Two actions on one blank form: inspect lists its fillable fields (full
 * name, type, page, the form's own tooltip, length limit, states or options),
 * so the model fills fields by the names the current edition really has,
 * never by names it remembers; fill fills them and stores the filled PDF on
 * the matter, with its rendered pages kept for render_and_qa_docx.
 *
 * The blank form is the current PDF on uscis.gov, or a blank form the
 * attorney uploaded to the matter (malware-clean, read at its scanned
 * version). The uscis.gov PDF is found here, not by the model: fetch_uscis_page
 * returns a page's text without its links, so the model cannot see the PDF's
 * address. The tool fetches the form's page (https://www.uscis.gov/i-90 or
 * /g-28, or another uscis.gov page the model names), takes the link to the
 * form's own PDF from its HTML, and downloads that, on the same https-only,
 * redirect-checked terms as fetch_uscis_page; both requests go to the run's
 * verification log with their hashes. Inspect and fill read the same download.
 * A downloaded PDF is a file from the internet, and createGeneratedDocument
 * stores the filled copy as "clean" (the ingest job does not scan it again),
 * so it is scanned with ClamAV first, as an upload is, before any parser
 * reads it: only a scan that ran and found nothing lets it be used, and
 * otherwise the model is told to use an uploaded blank (fail closed).
 *
 * What the model cannot control (docs/ADDING_A_SKILL.md 2.8): the firm's and
 * the representative's details. Fields that hold them (the G-28's attorney
 * blocks, the I-90 Part 7 preparer block) take a firm_value the server fills
 * from ctx.firmIdentity, the run's snapshot, for the default signer or the
 * roster entry the model names; a typed value carrying the firm's or a roster
 * member's name, bar number, EOIR ID, email or phone is refused. No signature
 * is ever put on a form: the script refuses signature fields, so no signature
 * image is read and no firm_signature.applied entry is written.
 */

const SCRIPT_PATH = path.join(DOCX_TEMPLATES_DIR, "i90-packet-build", "fill_uscis_form.py");
const BLANK_FORM_FILE = "form.pdf";
const SPEC_FILE = "spec.json";
const FILLED_FORM_FILE = "filled.pdf";
const PDF_MIME = "application/pdf";
// A blank USCIS form is a few MB at most.
const MAX_FORM_PDF_BYTES = 20 * 1024 * 1024;
const FORM_FETCH_TIMEOUT_MS = 30_000;
const MAX_FORM_REDIRECTS = 5;
const SCRIPT_TIMEOUT_MS = 120_000;
// clamscan loads the whole signature database on every run (tens of seconds
// on a small VM), as in the document-ingest job, so its timeout is generous.
const SCAN_TIMEOUT_MS = 8 * 60_000;
const SCANNED_FORM_FILE = "download.pdf";
// The field list of a long form, as JSON, is well under this.
const SCRIPT_MAX_BUFFER = 8 * 1024 * 1024;
// JSON around a tool result in every later request, on top of the text.
const RESULT_JSON_OVERHEAD_BYTES = 200;
const MAX_ENTRY_ERRORS = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
// Blank USCIS forms are published on uscis.gov only.
const FORM_PDF_HOSTS = new Set(["www.uscis.gov", "uscis.gov"]);
// Each form's page on uscis.gov, which links its current fillable PDF (as
// href="/sites/default/files/document/forms/i-90.pdf" when this was written)
// and its instructions. Used when the model names no other source.
const FORM_PAGE_URLS: Record<I90PacketForm, string> = {
  "I-90": "https://www.uscis.gov/i-90",
  "G-28": "https://www.uscis.gov/g-28",
};
const HREF = /\bhref\s*=\s*["']([^"']+)["']/gi;
// How many of a page's other PDF links an error lists for the model.
const MAX_LISTED_PDF_LINKS = 15;

// ---------------------------------------------------------------- script reports

const scriptFailureSchema = z.object({ ok: z.literal(false), errors: z.array(z.string()) });

const inspectedFieldSchema = z.object({
  name: z.string(),
  type: z.string(),
  page: z.number().optional(),
  tooltip: z.string().optional(),
  read_only: z.boolean().optional(),
  max_length: z.number().optional(),
  multiline: z.boolean().optional(),
  states: z.array(z.string()).optional(),
  options: z.array(z.string()).optional(),
  editable: z.boolean().optional(),
  signature: z.boolean().optional(),
  value: z.string().optional(),
});
type InspectedField = z.infer<typeof inspectedFieldSchema>;

const inspectReportSchema = z.object({
  ok: z.literal(true),
  encrypted: z.boolean(),
  has_xfa: z.boolean(),
  page_count: z.number(),
  edition_text: z.array(z.string()),
  form_numbers: z.array(z.string()),
  field_count: z.number(),
  pushbuttons_skipped: z.number(),
  fields: z.array(inspectedFieldSchema),
  warnings: z.array(z.string()),
});
type InspectReport = z.infer<typeof inspectReportSchema>;

const fillReportSchema = z.object({
  ok: z.literal(true),
  filled: z.number(),
  page_count: z.number(),
  blank_text_fields: z.array(z.string()),
  blank_text_field_count: z.number(),
  unset_checkboxes_and_radios: z.number(),
  signature_fields_left_blank: z.array(z.string()),
  removed: z.array(z.string()),
});
type FillReport = z.infer<typeof fillReportSchema>;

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
    return output.length > 2000 ? `...${output.slice(-2000)}` : output;
  }
  return String(err);
}

/** Runs the form script sandboxed in workDir: the JSON report it printed, or the errors it gave. */
async function runFormScript(args: string[], workDir: string): Promise<{ report: unknown } | { errors: string[] }> {
  const { stdout } = await execUntrusted("python3", [SCRIPT_PATH, ...args], {
    workDir,
    timeoutMs: SCRIPT_TIMEOUT_MS,
    maxBuffer: SCRIPT_MAX_BUFFER,
  });
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start === -1 || end < start) throw new Error(`fill_uscis_form.py printed no report: ${stdout.slice(0, 500)}`);
  const report: unknown = JSON.parse(stdout.slice(start, end + 1));
  const failure = scriptFailureSchema.safeParse(report);
  return failure.success ? { errors: failure.data.errors } : { report };
}

// ---------------------------------------------------------------- the blank form

type BlankForm = { bytes: Buffer; source: string; sha256: string };

function sha256(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/** Why a URL may not be fetched as a blank form, or null when it may. */
function formUrlProblem(url: URL): string | null {
  if (url.protocol !== "https:") return `only https:// URLs are reachable (got ${url.protocol}//${url.hostname})`;
  if (url.username || url.password) return "URLs with credentials are not fetched";
  if (url.port && url.port !== "443") return `only the standard https port is reachable (got port ${url.port})`;
  if (!FORM_PDF_HOSTS.has(url.hostname)) return `blank forms are fetched from uscis.gov only (got ${url.hostname})`;
  return null;
}

/** A response body, or null when it is larger than maxBytes (reading stops there). */
async function readBodyUpTo(res: Response, maxBytes: number): Promise<Buffer | null> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

type UscisResponse = { bytes: Buffer; url: URL };

/**
 * One GET on uscis.gov, following redirects only within uscis.gov. Every
 * request that reached the site is written to the run's verification log (as
 * fetch_uscis_page entries: the same allow-listed, app-recorded retrieval),
 * with the hash of what came back, so the attorney can see which page and
 * which file the forms were filled from.
 */
async function fetchFromUscis(rawUrl: string, form: I90PacketForm, ctx: ToolExecutionContext): Promise<UscisResponse | string> {
  let current: URL;
  try {
    current = new URL(rawUrl.trim());
  } catch {
    return `Invalid URL: ${rawUrl}`;
  }
  const firstProblem = formUrlProblem(current);
  if (firstProblem) return `Fetch blocked: ${firstProblem}.`;

  const requestedUrl = current.toString();
  const redirects: string[] = [];
  const log = (status: number | string, extra: Partial<VerificationLogEntry> = {}) => {
    ctx.verificationLog.push({
      source: "fetch_uscis_page",
      url: current.toString(),
      ...(current.toString() !== requestedUrl ? { requestedUrl } : {}),
      ...(redirects.length ? { redirects: [...redirects] } : {}),
      fetchedAt: new Date().toISOString(),
      status,
      ...extra,
    });
  };
  const signal = AbortSignal.timeout(FORM_FETCH_TIMEOUT_MS);

  try {
    for (let hop = 0; ; hop++) {
      const res = await fetch(current.toString(), { signal, redirect: "manual" });
      if (REDIRECT_STATUSES.has(res.status)) {
        await res.body?.cancel().catch(() => {});
        const location = res.headers.get("location");
        if (!location) {
          log(res.status);
          return `Fetch failed: HTTP ${res.status} redirect with no Location.`;
        }
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          log("redirect_blocked");
          return "Fetch blocked: the page redirected to an invalid URL.";
        }
        const problem = formUrlProblem(next);
        if (problem) {
          log("redirect_blocked");
          return `Fetch blocked: ${current.toString()} redirected to ${next.toString()}, and ${problem}.`;
        }
        if (hop >= MAX_FORM_REDIRECTS) {
          log("too_many_redirects");
          return `Fetch failed: more than ${MAX_FORM_REDIRECTS} redirects.`;
        }
        redirects.push(current.toString());
        current = next;
        continue;
      }

      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        log(res.status);
        return `Fetch failed: HTTP ${res.status} from ${current.toString()}.`;
      }
      const bytes = await readBodyUpTo(res, MAX_FORM_PDF_BYTES);
      if (!bytes) {
        log("too_large");
        return `Fetch failed: ${current.toString()} is larger than ${MAX_FORM_PDF_BYTES / (1024 * 1024)} MB, which no blank form or form page is.`;
      }
      log(res.status, {
        contentHash: sha256(bytes).slice(0, 16),
        title: looksLikePdf(bytes) ? `Blank Form ${form} (PDF)` : `Form ${form} page (searched for its PDF link)`,
      });
      return { bytes, url: current };
    }
  } catch (err) {
    log(0);
    return `Fetch failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/**
 * The links in a uscis.gov page's HTML to PDFs on uscis.gov, split into the
 * form's own fillable PDF (the file named after the form, "i-90.pdf", not its
 * instructions, "i-90instr.pdf") and the rest.
 */
function pdfLinksIn(html: string, page: URL, form: I90PacketForm): { formPdfs: URL[]; otherPdfs: URL[] } {
  const fileName = `/${form.toLowerCase()}.pdf`;
  const links = new Map<string, URL>();
  for (const match of html.matchAll(HREF)) {
    let link: URL;
    try {
      link = new URL(match[1].replace(/&amp;/g, "&").trim(), page);
    } catch {
      continue;
    }
    link.hash = "";
    if (formUrlProblem(link) || !link.pathname.toLowerCase().endsWith(".pdf")) continue;
    links.set(link.toString(), link);
  }
  const all = [...links.values()];
  const named = all.filter((link) => link.pathname.toLowerCase().endsWith(fileName));
  // Where a page links more than one file of that name, the forms library's
  // copy is the form.
  const inFormsLibrary = named.filter((link) => link.pathname.toLowerCase().includes("/document/forms/"));
  const formPdfs = inFormsLibrary.length > 0 ? inFormsLibrary : named;
  return { formPdfs, otherPdfs: all.filter((link) => !formPdfs.includes(link)) };
}

/**
 * Scans a downloaded blank form with ClamAV, sandboxed, with the flags and
 * exit-code reading of the document-ingest job's scan (src/services/ingest/
 * ingest.ts scanWithClamAv). Fails closed: null only when clamscan ran and
 * found nothing; otherwise why the file is not used (infected, too large to
 * scan fully, scanner missing or failed, sandbox unavailable).
 */
async function scanDownloadedForm(bytes: Buffer): Promise<string | null> {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "formscan-"));
  try {
    const filePath = path.join(workDir, SCANNED_FORM_FILE);
    await fs.writeFile(filePath, bytes);
    const maxMb = Math.ceil(MAX_FORM_PDF_BYTES / (1024 * 1024));
    try {
      await execUntrusted(
        "clamscan",
        [
          "--no-summary",
          "--stdout",
          `--max-filesize=${maxMb}M`,
          `--max-scansize=${maxMb * 4}M`,
          "--alert-exceeds-max=yes",
          filePath,
        ],
        { workDir, timeoutMs: SCAN_TIMEOUT_MS }
      );
      // Exit code 0: no virus found.
      return null;
    } catch (err) {
      if (err instanceof UntrustedToolSandboxError) return `the worker ${err.message}`;
      const e = err as Error & { code?: string | number; stdout?: string; stderr?: string; killed?: boolean };
      if (e.code === "ENOENT") return "ClamAV (clamscan) is not installed on this worker";
      // Exit codes: 1 virus found, 2 an error occurred.
      const found = /: (.+) FOUND\s*$/m.exec(e.stdout ?? "");
      if (e.code === 1 && found) {
        const signature = found[1].trim();
        return signature.startsWith("Heuristics.Limits.Exceeded")
          ? `the file exceeds ClamAV's scanning limits (${signature}), so it cannot be marked clean`
          : `ClamAV detected ${signature}`;
      }
      if (e.killed) return "the malware scan timed out";
      const detail = (e.stderr || e.stdout || e.message).trim().split("\n").filter(Boolean).slice(-2).join(" ");
      return `ClamAV failed (${typeof e.code === "number" ? `exit ${e.code}: ` : ""}${detail.slice(0, 300)})`;
    }
  } finally {
    await cleanupWorkDir(workDir);
  }
}

// The blank forms this run downloaded, by form and requested URL, so inspect
// and fill read the same file and uscis.gov is asked once per form; or why a
// download that failed its malware scan is not used, so it is not fetched
// and scanned again. Keyed by the run's tool context, which lives as long as
// the run.
const downloadedBlankForms = new WeakMap<ToolExecutionContext, Map<string, BlankForm | string>>();

/**
 * The form's blank fillable PDF from uscis.gov, scanned clean. rawUrl is the
 * form's page (the default) or another uscis.gov page that links it, whose
 * HTML gives the PDF's address, or the PDF itself.
 */
async function fetchBlankFormPdf(rawUrl: string, form: I90PacketForm, ctx: ToolExecutionContext): Promise<BlankForm | string> {
  const cacheKey = `${form} ${rawUrl}`;
  const cached = downloadedBlankForms.get(ctx)?.get(cacheKey);
  if (cached !== undefined) return cached;

  const first = await fetchFromUscis(rawUrl, form, ctx);
  if (typeof first === "string") return first;
  let blank: BlankForm;
  if (looksLikePdf(first.bytes)) {
    blank = { bytes: first.bytes, source: first.url.toString(), sha256: sha256(first.bytes) };
  } else {
    // A web page: the PDF is the one it links under the form's own file name.
    const { formPdfs, otherPdfs } = pdfLinksIn(first.bytes.toString("utf-8"), first.url, form);
    if (formPdfs.length !== 1) {
      const listed = (formPdfs.length > 1 ? formPdfs : otherPdfs).slice(0, MAX_LISTED_PDF_LINKS).map(String);
      return (
        `${first.url.toString()} is a web page, and ` +
        (formPdfs.length > 1
          ? `it links ${formPdfs.length} files named ${form.toLowerCase()}.pdf: ${listed.join(", ")}. Call again with blank_form_url set to the one that is the current fillable Form ${form}.`
          : `it links no file named ${form.toLowerCase()}.pdf on uscis.gov` +
            (listed.length > 0
              ? `; the PDFs it links are ${listed.join(", ")}. If one of them is the fillable Form ${form}, call again with blank_form_url set to it.`
              : ".")) +
        ` Otherwise leave blank_form_url out to use ${FORM_PAGE_URLS[form]}, or ask for the blank form to be uploaded to the matter (blank_form_document), and report the filled form as not generated until then.`
      );
    }
    const pdf = await fetchFromUscis(formPdfs[0].toString(), form, ctx);
    if (typeof pdf === "string") return pdf;
    if (!looksLikePdf(pdf.bytes)) {
      return `${pdf.url.toString()}, the Form ${form} PDF link on ${first.url.toString()}, did not return a PDF. Use a blank form uploaded to the matter (blank_form_document) instead, or report the filled form as not generated.`;
    }
    blank = {
      bytes: pdf.bytes,
      source: `${pdf.url.toString()} (linked from ${first.url.toString()})`,
      sha256: sha256(pdf.bytes),
    };
  }

  // Before any parser reads it, and before a filled copy (stored "clean")
  // can reach the matter.
  const scanProblem = await scanDownloadedForm(blank.bytes);
  const outcome: BlankForm | string = scanProblem
    ? `The blank Form ${form} downloaded from ${blank.source} (sha256 ${blank.sha256.slice(0, 16)}) is not used: it did not pass the malware scan (${scanProblem}). ` +
      `Ask for the current blank fillable Form ${form} to be uploaded to the matter and use it with blank_form_document, and until then report the filled form as not generated, and why.`
    : blank;
  if (scanProblem) console.warn(`[i90-packet-build] blank Form ${form} from ${blank.source} refused: ${scanProblem}`);

  const downloads = downloadedBlankForms.get(ctx) ?? new Map<string, BlankForm | string>();
  downloads.set(cacheKey, outcome);
  downloadedBlankForms.set(ctx, downloads);
  return outcome;
}

type MatterDocument = {
  id: string;
  fileName: string;
  malwareScanStatus: string;
  s3Bucket: string;
  s3Key: string;
  s3VersionId: string | null;
  version: number;
  createdAt: Date;
};

/**
 * A blank form the attorney uploaded to this matter, named by id or by file
 * name (the document labels show file names; the inventory also lists each document_id): clean, a PDF by
 * content, read at the version the malware scan read.
 */
async function loadBlankFormDocument(reference: string, ctx: ToolExecutionContext): Promise<BlankForm | string> {
  // The label quotes the file name; take it with or without the quotes.
  const ref = reference.trim().replace(/^"(.*)"$/, "$1").trim();
  let doc: MatterDocument | null;
  if (UUID.test(ref)) {
    doc = await getMatterDocument(ctx.tenantId, ctx.matterId, ref);
    if (!doc) return `No document with id ${ref} is on this matter.`;
  } else {
    const rows: MatterDocument[] = await withTenantContext(ctx.tenantId, (tx) =>
      tx
        .select({
          id: documents.id,
          fileName: documents.fileName,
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
    if (clean.length > 1) {
      return (
        `Several documents on this matter are named "${ref}": ` +
        clean.map((r) => `id ${r.id} (version ${r.version}, uploaded ${r.createdAt.toISOString().slice(0, 10)})`).join("; ") +
        ". Call again with the id of the one to use."
      );
    }
    doc = clean[0] ?? rows[0]; // an unscanned one is refused below, with its status
  }
  if (doc.malwareScanStatus !== "clean") {
    return `"${doc.fileName}" has not passed the malware scan (status: ${doc.malwareScanStatus}), so it is not used. Only documents that scanned clean are filled.`;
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
  if (!looksLikePdf(bytes)) return `"${doc.fileName}" is not a PDF by its content, so it is not a fillable form.`;
  return { bytes, source: `matter document "${doc.fileName}" (id ${doc.id})`, sha256: sha256(bytes) };
}

// ---------------------------------------------------------------- firm identity values

type UnitType = "apt" | "ste" | "flr";
type FirmAddress = {
  street: string | null;
  unitType: UnitType | null;
  unitNumber: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
};

// "<street lines>, City, ST 12345" once the address lines are joined; a
// trailing country is dropped first.
const CITY_STATE_ZIP = /^(.*\S)\s*,\s*([^,]+?)\s*,?\s+([A-Za-z]{2})\.?\s+(\d{5}(?:-\d{4})?)$/;
const TRAILING_COUNTRY = /\s*,?\s*(USA|U\.S\.A\.|U\.S\.|United States(?: of America)?)\s*$/i;
// A unit designator at the end of the street part, its number holding a digit
// ("Suite 300", "Ste 4B"), so a street named "Floor Ave" is not read as one.
const UNIT = /^(.*?)\s*,?\s*\b(apt\.?|apartment|ste\.?|suite|fl\.?|flr\.?|floor)\s*#?\s*([A-Za-z]?\d[A-Za-z0-9-]*)$/i;

/**
 * The firm's address lines split the way USCIS forms ask for them. Nothing
 * that does not read as "street, City, ST ZIP" is guessed: those parts stay
 * null and print as placeholders.
 */
function parseFirmAddress(lines: readonly string[]): FirmAddress {
  const joined = lines
    .map((l) => l.trim())
    .filter(Boolean)
    .join(", ")
    .replace(TRAILING_COUNTRY, "");
  const empty: FirmAddress = { street: null, unitType: null, unitNumber: null, city: null, state: null, zip: null };
  if (!joined) return empty;
  const match = CITY_STATE_ZIP.exec(joined);
  if (!match) return { ...empty, street: joined };
  const [, streetPart, city, state, zip] = match;
  const unit = UNIT.exec(streetPart);
  const unitWord = unit?.[2].toLowerCase().replace(/\.$/, "");
  const unitType: UnitType | null = !unitWord
    ? null
    : unitWord.startsWith("ap")
      ? "apt"
      : unitWord.startsWith("f")
        ? "flr"
        : "ste";
  return {
    street: (unit ? unit[1] : streetPart).replace(/,\s*$/, "").trim() || null,
    unitType,
    unitNumber: unit ? unit[3] : null,
    city: city.trim(),
    state: state.toUpperCase(),
    zip,
  };
}

const ESQUIRE = /,?\s*(esq\.?|esquire)\s*$/i;
const NAME_SUFFIXES = new Set(["jr", "jr.", "sr", "sr.", "ii", "iii", "iv"]);

/** A roster name split at spaces: first word given, last word family (with a Jr./III suffix), the rest middle. */
function splitPersonName(fullName: string): { given: string; middle: string; family: string } {
  const tokens = fullName.replace(ESQUIRE, "").trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { given: "", middle: "", family: "" };
  if (tokens.length === 1) return { given: "", middle: "", family: tokens[0] };
  const family = [tokens.pop()!];
  if (tokens.length > 1 && NAME_SUFFIXES.has(family[0].toLowerCase())) family.unshift(tokens.pop()!);
  const given = tokens.shift()!;
  return { given, middle: tokens.join(" "), family: family.join(" ").replace(/,/g, "") };
}

type ResolvedFirmValue = { value: string } | { checked: boolean };

/**
 * Resolves firm_value keys for one fill from the run's firm identity and the
 * chosen signer. Records the bracketed placeholders it had to print and what
 * it derived (the name split, the address split) for the tool's notes.
 */
function firmValueResolver(identity: FirmIdentitySnapshot | null, signer: FirmIdentitySnapshotAttorney | null) {
  const placeholders = new Set<string>();
  const derived = new Set<string>();
  const firm = identity?.firm ?? null;
  const address = parseFirmAddress(firm?.addressLines ?? []);
  const name = signer ? splitPersonName(signer.fullName) : null;

  const text = (value: string | null | undefined, placeholder: string): ResolvedFirmValue => {
    if (value) return { value };
    placeholders.add(placeholder);
    return { value: placeholder };
  };
  const digits = (value: string | null | undefined, placeholder: string): ResolvedFirmValue =>
    value ? { value: value.replace(/\D/g, "") } : text(null, placeholder);
  const addressPart = (value: string | null, placeholder: string): ResolvedFirmValue => {
    derived.add(
      `the firm address was read as street "${address.street ?? ""}", ${address.unitType ? `${address.unitType} "${address.unitNumber}", ` : ""}city "${address.city ?? ""}", state "${address.state ?? ""}", ZIP "${address.zip ?? ""}"`
    );
    return text(value, placeholder);
  };
  const namePart = (value: string | undefined, placeholder: string): ResolvedFirmValue => {
    if (signer && name) {
      derived.add(
        `the roster name "${signer.fullName}" was split as given "${name.given}", middle "${name.middle}", family "${name.family}"`
      );
    }
    return text(value, placeholder);
  };

  const resolve = (key: I90FormFirmValue): ResolvedFirmValue => {
    switch (key) {
      case "firm_name":
        return text(firm?.legalName, "[FIRM NAME]");
      case "firm_street_number_and_name":
        return addressPart(address.street, "[FIRM STREET ADDRESS]");
      case "firm_unit_number":
        // No unit is not a gap: the field stays blank.
        return { value: address.unitNumber ?? "" };
      case "firm_unit_is_apt":
        return { checked: address.unitType === "apt" };
      case "firm_unit_is_ste":
        return { checked: address.unitType === "ste" };
      case "firm_unit_is_flr":
        return { checked: address.unitType === "flr" };
      case "firm_city":
        return addressPart(address.city, "[FIRM CITY]");
      case "firm_state":
        return addressPart(address.state, "[FIRM STATE]");
      case "firm_zip_code":
        return addressPart(address.zip, "[FIRM ZIP CODE]");
      case "firm_phone":
        return text(firm?.phone, "[FIRM PHONE]");
      case "firm_phone_digits":
        return digits(firm?.phone, "[FIRM PHONE]");
      case "firm_fax":
        // A firm without a fax leaves the field blank; that is not a gap.
        return { value: firm?.fax ?? "" };
      case "firm_fax_digits":
        return { value: firm?.fax ? firm.fax.replace(/\D/g, "") : "" };
      case "firm_email":
        return text(firm?.email, "[FIRM EMAIL]");
      case "signer_full_name":
        return text(signer?.fullName, "[ATTORNEY NAME]");
      case "signer_family_name":
        return namePart(name?.family, "[ATTORNEY FAMILY NAME]");
      case "signer_given_name":
        return namePart(name?.given, "[ATTORNEY GIVEN NAME]");
      case "signer_middle_name":
        // Many names have none: blank, not a placeholder.
        return { value: name?.middle ?? "" };
      case "signer_licensing_authority":
        return text(signer?.barState, "[LICENSING AUTHORITY]");
      case "signer_bar_number":
        return text(signer?.barNumber, "[ATTORNEY BAR NUMBER]");
      case "signer_eoir_id":
        return text(signer?.eoirId, "[EOIR ID]");
      case "signer_email":
        return text(signer?.email, "[ATTORNEY EMAIL]");
      case "signer_is_attorney":
        return { checked: signer?.role === "attorney" };
      case "signer_is_accredited_representative":
        return { checked: signer?.role === "accredited_representative" };
    }
  };
  return { resolve, placeholders, derived };
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Which firm or roster detail a typed value carries, or null. Those details
 * reach a form only through firm_value, filled by the server (2.8).
 */
function firmDetailIn(value: string, identity: FirmIdentitySnapshot | null): string | null {
  const text = normalizeText(value);
  if (!text || !identity) return null;
  const firm = identity.firm;
  if (firm?.legalName && text.includes(normalizeText(firm.legalName))) return "the firm's name";
  if (firm?.email && text === normalizeText(firm.email)) return "the firm's email";
  const digits = value.replace(/\D/g, "");
  for (const number of [firm?.phone, firm?.fax]) {
    const numberDigits = number?.replace(/\D/g, "") ?? "";
    if (numberDigits.length >= 7 && digits === numberDigits && /^[\d\s().+-]+$/.test(value)) {
      return "the firm's phone or fax number";
    }
  }
  for (const attorney of identity.attorneys) {
    const name = normalizeText(attorney.fullName.replace(ESQUIRE, ""));
    if (name.length >= 5 && text.includes(name)) return `the name of ${attorney.fullName}, a roster member`;
    if (attorney.barNumber && attorney.barNumber.length >= 4 && text === normalizeText(attorney.barNumber)) {
      return "a roster member's bar number";
    }
    if (attorney.eoirId && attorney.eoirId.length >= 4 && text === normalizeText(attorney.eoirId)) {
      return "a roster member's EOIR ID";
    }
    if (attorney.email && text === normalizeText(attorney.email)) return "a roster member's email";
  }
  return null;
}

type CompletedFill = {
  spec: I90FormFillSpec;
  firmValueCount: number;
  notes: string[];
};

/**
 * The script's spec from the model's entries: each firm_value replaced by the
 * value or checkbox state the server resolved from the run's firm identity,
 * every typed value checked for firm details. The signer is the roster entry
 * the model names by id, or the default signer.
 */
function completeFillSpec(request: I90FormFillInput, ctx: ToolExecutionContext): CompletedFill | { error: string } {
  const identity = ctx.firmIdentity;
  let signer = defaultSigner(identity);
  if (request.signer_attorney_id?.trim()) {
    signer = identity?.attorneys.find((a) => a.id === request.signer_attorney_id?.trim()) ?? null;
    if (!signer) {
      return {
        error: `signer_attorney_id "${request.signer_attorney_id}" is not on this firm's roster. Use an id from the FIRM IDENTITY section, or leave it out to use the default signer.`,
      };
    }
  }
  const firmValues = firmValueResolver(identity, signer);

  const errors: string[] = [];
  const fields: I90FormFillSpec["fields"] = [];
  let firmValueCount = 0;
  let usesSigner = false;
  for (const entry of request.fields ?? []) {
    const given = (["value", "checked", "state", "firm_value"] as const).filter((key) => entry[key] !== undefined);
    if (given.length !== 1) {
      errors.push(`${entry.name}: give exactly one of value, checked, state or firm_value (got ${given.join(", ") || "none"}).`);
      continue;
    }
    if (entry.firm_value !== undefined) {
      firmValueCount++;
      if (entry.firm_value.startsWith("signer_")) usesSigner = true;
      fields.push({ name: entry.name, ...firmValues.resolve(entry.firm_value) });
      continue;
    }
    if (entry.value !== undefined) {
      const detail = firmDetailIn(entry.value, identity);
      if (detail) {
        errors.push(
          `${entry.name}: the value carries ${detail}. Firm and representative details are filled by the app: give the matching firm_value instead.`
        );
        continue;
      }
      fields.push({ name: entry.name, value: entry.value });
    } else if (entry.checked !== undefined) {
      fields.push({ name: entry.name, checked: entry.checked });
    } else {
      fields.push({ name: entry.name, state: entry.state });
    }
  }
  if (errors.length > 0) {
    const more = errors.length - MAX_ENTRY_ERRORS;
    return {
      error: `Not filled: ${errors.slice(0, MAX_ENTRY_ERRORS).join(" ")}${more > 0 ? ` ... and ${more} more.` : ""} Call again with corrected fields.`,
    };
  }
  const spec = i90FormFillSpecSchema.safeParse({ fields });
  if (!spec.success) return { error: `Could not complete the fill: ${spec.error.message}` };

  const notes: string[] = [];
  if (firmValueCount > 0) {
    const firmName = identity?.firm?.legalName ?? "[FIRM NAME]";
    notes.push(
      usesSigner && signer
        ? `The app filled ${firmValueCount} field(s) from the firm identity: ${firmName}, with ${signer.fullName} (${signer.role === "accredited_representative" ? "accredited representative" : "attorney"}) as the representative.`
        : `The app filled ${firmValueCount} field(s) from the firm identity of ${firmName}.`
    );
    if (usesSigner && !signer) notes.push("No default signer is set on the firm's roster, so the representative's details are placeholders.");
    if (firmValues.derived.size > 0) {
      notes.push(`Derived from the firm identity: ${[...firmValues.derived].join("; ")}. Check these on the rendered pages and flag any that is wrong.`);
    }
    if (firmValues.placeholders.size > 0) {
      notes.push(
        `The firm identity is incomplete, so the form carries ${[...firmValues.placeholders].join(", ")}. ` +
          "Flag in your report that the firm identity setup is incomplete and that these must be filled before the form is filed."
      );
    }
  }
  return { spec: spec.data, firmValueCount, notes };
}

// ---------------------------------------------------------------- results

/** One inspected field as a line: full name | type | page | tooltip | details. */
function formatField(field: InspectedField): string {
  const details: string[] = [];
  if (field.max_length !== undefined) details.push(`max ${field.max_length} characters`);
  if (field.multiline) details.push("multiline");
  if (field.states) details.push(`states: ${field.states.join(", ") || "none"}`);
  if (field.options) details.push(`options: ${field.options.join(", ")}`);
  if (field.editable) details.push("other values allowed");
  if (field.read_only) details.push("read-only");
  if (field.signature) details.push("SIGNATURE, never filled");
  if (field.value) details.push(`prefilled: ${field.value}`);
  return [
    field.name,
    field.type,
    field.page ? `p${field.page}` : "p?",
    field.tooltip || "(no tooltip)",
    ...(details.length ? [details.join("; ")] : []),
  ].join(" | ");
}

function formatInspection(report: InspectReport, form: string, blank: BlankForm): string {
  const formKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const otherForms = report.form_numbers.filter((f) => formKey(f) !== formKey(form));
  const header = [
    `Blank Form ${form}: ${blank.source} (sha256 ${blank.sha256.slice(0, 16)}), ${report.page_count} page(s).`,
    report.edition_text.length > 0
      ? `Edition printed on the form: ${report.edition_text.join("; ")}. Confirm on uscis.gov that it is the current edition.`
      : "No edition line could be read from the form's first or last page: confirm the edition from the form's page on uscis.gov and the rendered pages.",
    report.form_numbers.length > 0 && otherForms.length === report.form_numbers.length
      ? `Its first page names ${report.form_numbers.map((f) => `Form ${f}`).join(", ")}, not Form ${form}: check that this is the right blank form.`
      : "",
    report.has_xfa ? "It is a hybrid XFA form: filling removes the XFA data so every viewer shows the filled fields." : "",
    ...report.warnings,
    `${report.field_count} fillable field(s)${report.pushbuttons_skipped ? ` (${report.pushbuttons_skipped} buttons such as Print or Clear left out)` : ""}, one per line as: full name | type | page | the form's tooltip | details. Fill each by its full name exactly as written here.`,
  ];
  return [...header.filter(Boolean), "", ...report.fields.map(formatField)].join("\n");
}

function formatFillResult(params: {
  documentId: string;
  fileName: string;
  pageCount: number;
  form: string;
  blank: BlankForm;
  report: FillReport;
  completed: CompletedFill;
}): string {
  const { report } = params;
  const blankList = report.blank_text_fields.join(", ");
  return [
    `Filled Form ${params.form}: document_id ${params.documentId} ("${params.fileName}", ${params.pageCount} page(s)), from ${params.blank.source} (sha256 ${params.blank.sha256.slice(0, 16)}).`,
    `${report.filled} field(s) filled, ${params.completed.firmValueCount} of them from the firm identity.`,
    ...params.completed.notes,
    report.blank_text_field_count > 0
      ? `Text and choice fields still blank (${report.blank_text_field_count}${report.blank_text_field_count > report.blank_text_fields.length ? `, first ${report.blank_text_fields.length} listed` : ""}): ${blankList}.`
      : "No text or choice field is blank.",
    `Checkboxes and radio groups left unset: ${report.unset_checkboxes_and_radios}.`,
    report.signature_fields_left_blank.length > 0
      ? `Signature fields left blank for the signer: ${report.signature_fields_left_blank.join(", ")}.`
      : "",
    report.removed.length > 0 ? `Removed from the blank form: ${report.removed.join("; ")}.` : "",
    "Call render_and_qa_docx with this document_id to look at the filled pages, and check them against your answer table. Each fill saves a new document: refill only to fix a problem, and report only the final document_id.",
  ]
    .filter(Boolean)
    .join("\n");
}

// Combining diacritical marks (U+0300 to U+036F), left after NFKD splits an
// accented letter; built from char codes so this source file stays ASCII.
const COMBINING_MARKS = new RegExp(`[${String.fromCharCode(0x300)}-${String.fromCharCode(0x36f)}]`, "g");

/** The model's file name made safe for the documents list and the S3 key: printable ASCII, always .pdf. */
function safePdfFileName(raw: string | undefined, form: string): string {
  const base = (raw ?? "")
    .normalize("NFKD")
    .replace(COMBINING_MARKS, "")
    .replace(/\.pdf$/i, "")
    .replace(/[^A-Za-z0-9 ._()-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+|[\s.]+$/g, "")
    .slice(0, 100)
    .trim();
  return `${base || `Form ${form} - DRAFT`}.pdf`;
}

/** Removes everything in workDir except the page images render_and_qa_docx reads later. */
async function removeAllButPageImages(workDir: string): Promise<void> {
  for (const entry of await fs.readdir(workDir)) {
    if (!/^page.*\.jpg$/.test(entry)) await fs.rm(path.join(workDir, entry), { recursive: true, force: true });
  }
}

/** Charges a text result to the run's request budget; false when it does not fit. */
function chargeRequestBytes(content: string, ctx: ToolExecutionContext): boolean {
  const cost = JSON.stringify(content).length + RESULT_JSON_OVERHEAD_BYTES;
  if (ctx.requestBytes.used + cost > ctx.requestBytes.limit) return false;
  ctx.requestBytes.used += cost;
  return true;
}

// ---------------------------------------------------------------- the tool

async function executeFillUscisFormPdf(input: unknown, ctx: ToolExecutionContext) {
  const fail = (content: string) => ({ content, isError: true });
  const parsed = i90FormFillInputSchema.safeParse(input);
  if (!parsed.success) {
    return fail(`Input validation failed: ${parsed.error.message}. Call fill_uscis_form_pdf again with corrected input.`);
  }
  const request = parsed.data;
  const url = request.blank_form_url?.trim() ?? "";
  const documentRef = request.blank_form_document?.trim() ?? "";
  if (url && documentRef) {
    return fail(
      "Give blank_form_url or blank_form_document, not both. Leave both out to take the form from its uscis.gov page."
    );
  }

  let completed: CompletedFill | null = null;
  if (request.action === "fill") {
    if (!request.fields?.length) {
      return fail("fill needs fields: one entry per field to fill, by the full names action inspect listed.");
    }
    const completion = completeFillSpec(request, ctx);
    if ("error" in completion) return fail(completion.error);
    completed = completion;
  }

  const blank = documentRef
    ? await loadBlankFormDocument(documentRef, ctx)
    : await fetchBlankFormPdf(url || FORM_PAGE_URLS[request.form], request.form, ctx);
  if (typeof blank === "string") return fail(blank);

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "formfill-"));
  let keepWorkDir = false;
  try {
    await fs.writeFile(path.join(workDir, BLANK_FORM_FILE), blank.bytes);

    let outcome: Awaited<ReturnType<typeof runFormScript>>;
    if (!completed) {
      try {
        outcome = await runFormScript(["inspect", BLANK_FORM_FILE], workDir);
      } catch (err) {
        return fail(`Could not read the blank form: ${describeExecError(err)}`);
      }
      if ("errors" in outcome) return fail(`Could not read the blank form: ${outcome.errors.join(" ")}`);
      const report = inspectReportSchema.safeParse(outcome.report);
      if (!report.success) return fail(`fill_uscis_form.py inspect printed an unexpected report: ${report.error.message}`);
      const content = formatInspection(report.data, request.form, blank);
      // The field list stays in every later request of the run.
      if (!chargeRequestBytes(content, ctx)) {
        return fail(
          "The field list does not fit: the conversation is too close to the API's request size limit. Report the filled form as not generated, and why."
        );
      }
      return { content };
    }

    await fs.writeFile(path.join(workDir, SPEC_FILE), JSON.stringify(completed.spec, null, 2), "utf-8");
    try {
      outcome = await runFormScript(["fill", BLANK_FORM_FILE, SPEC_FILE, FILLED_FORM_FILE], workDir);
    } catch (err) {
      return fail(`Python form fill failed: ${describeExecError(err)}`);
    }
    if ("errors" in outcome) {
      return fail(`Not filled, nothing was saved: ${outcome.errors.join(" ")} Call again with corrected fields.`);
    }
    const report = fillReportSchema.safeParse(outcome.report);
    if (!report.success) return fail(`fill_uscis_form.py fill printed an unexpected report: ${report.error.message}`);

    const pdfPath = path.join(workDir, FILLED_FORM_FILE);
    const pdfBytes = await readToolOutput(pdfPath);
    let pageImagePaths: string[];
    try {
      pageImagePaths = await rasterizePdfPages(workDir, pdfPath);
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    // The blank form, the spec and the filled PDF's working copy are not
    // kept; the page images are, for render_and_qa_docx.
    await removeAllButPageImages(workDir);

    const fileName = safePdfFileName(request.file_name, request.form);
    const row = await createGeneratedDocument({
      tenantId: ctx.tenantId,
      matterId: ctx.matterId,
      fileName,
      contentType: PDF_MIME,
      body: pdfBytes,
      uploadedBy: ctx.requestedBy,
      type: "generated_draft",
    });
    // From here on the work directory belongs to the stored document's entry,
    // and cleanupGeneratedDocuments removes it at the end of the run.
    ctx.generatedDocuments.set(row.id, { documentRowId: row.id, pageImagePaths, workDir, origin: "generated" });
    keepWorkDir = true;

    const content = formatFillResult({
      documentId: row.id,
      fileName,
      pageCount: pageImagePaths.length,
      form: request.form,
      blank,
      report: report.data,
      completed,
    });
    // The document is stored either way; an oversized note must not hide its id.
    chargeRequestBytes(content, ctx);
    return { content };
  } finally {
    if (!keepWorkDir) await cleanupWorkDir(workDir);
  }
}

export const fillUscisFormPdfTool: SkillTool = {
  definition: {
    name: "fill_uscis_form_pdf",
    description:
      "Fill the official fillable PDF of Form I-90 or Form G-28 (SECTION 7 items 5 and 6) and save it to the matter's documents. It is the only way to produce the filled forms here; never draft a form as a Word document. " +
      "Two steps per form. (1) action inspect, with form. By default the app takes the blank form from uscis.gov itself: it opens the form's page (https://www.uscis.gov/i-90 or https://www.uscis.gov/g-28), finds the link to the form's fillable PDF in the page's HTML (fetch_uscis_page shows you text only, so you never need the PDF's address), and downloads it, so the edition is the one USCIS publishes now; the download is scanned for malware before it is opened, and one that does not scan clean is not used. Give blank_form_url only to name another uscis.gov page that links the form, or a PDF link a failed call listed; give blank_form_document instead for a blank form the attorney uploaded to the matter (its id, or its file name exactly as its label shows it). It returns the edition printed on the form and every fillable field: its full name, type, page, the form's own tooltip (which names the part and item), length limit, and checkbox states or options. " +
      "(2) action fill, with the same form and the same blank form source plus fields (the run reuses the file inspect downloaded): one entry per field to fill, by its full name exactly as inspect listed it, with value (text and choice fields: the answer exactly as in your answer table, plain ASCII, None or N/A for a truthful negative), checked (checkboxes) or state (radio groups, and checkboxes with several states). " +
      "For a field that holds the firm's or the representative's details (the G-28's attorney or representative blocks, the I-90 Part 7 preparer block) give firm_value instead: the app fills it from the firm identity in the FIRM IDENTITY section, for the default signer unless signer_attorney_id names another roster member. A typed value carrying the firm's or a roster member's name, bar number, EOIR ID, email or phone is refused. " +
      "Signature fields are never filled and no form is signed: leave the signature and its date for the signer, as SECTION 5 and item 5 say. An unknown field name, an answer longer than its field holds, or a value that is not one of a choice field's options is refused with the reason, and nothing is saved until the whole fill is valid. " +
      "fill returns a document_id and the fields still blank: then call render_and_qa_docx with the document_id to look at the filled pages and check them against your answer table. Each fill saves a new document: refill only to fix a problem, and report only the final document_id. " +
      "Every request it makes to uscis.gov (the form's page and its PDF) is written to the run's verification log with the hash of what came back.",
    input_schema: toJsonSchemaObject(i90FormFillInputSchema) as Anthropic.Tool.InputSchema,
  },
  execute: executeFillUscisFormPdf,
};

/**
 * i90-packet-build's QA gate (SECTION 8: "run i90-packet-review over your own
 * output and append its report"): loads i90-packet-review's instructions as
 * seeded. Tool key load_qa_gate_skill_i90_packet_review; the model sees it as
 * load_qa_gate_skill.
 */
export const loadI90PacketReviewTool: SkillTool = createQaGateSkillTool({
  toolName: "load_qa_gate_skill",
  companionSkill: "i90-packet-review",
  description:
    "Load the firm's i90-packet-review skill: the QA gate your SKILL.md SECTION 8 says to run over your own output. " +
    "Call it once, after the I-90 and G-28 are filled and the cover letter and client instruction sheet are generated, and you have checked their pages with render_and_qa_docx. " +
    "It returns that skill's instructions. Review the packet under them, as that skill's reviewer, put its report in qaGateReport, and what you resolved or left open in qaGateResolution. " +
    "If the build stopped at the scope or a routing gate (routingDetermination.buildProceeded false), no packet was assembled and there is nothing to review: do not call it, and omit qaGateReport. Takes no input.",
  unavailableInstruction:
    "Run the QA gate yourself: review the packet against your own SKILL.md (SECTIONS 1 to 6), fill qaGateReport in the shape its schema gives (i90-packet-review's report format, items 1 to 13), " +
    "and put in qaGateReport.escalationFlags that the i90-packet-review skill itself could not be loaded and must be run separately on this matter.",
  runNotes: [
    "You are now the reviewer this skill hands its output to. Apply the instructions below to the packet you built in this run: the answer table, the filled I-90 and G-28 (fill_uscis_form_pdf), the cover letter and client instruction sheet (generate_document), the evidence index, and the fee and filing checklist.",
    "Its \"Before anything\" basics come from the matter documents in the first message and the attorney's case note: a basic they do not confirm is not provided. The packet under review is what this run built; a component it did not build (fee payment, signed forms, the client file copy, proof of mailing) is not provided.",
    "The forms are unsigned by design: fill_uscis_form_pdf never fills a signature field, and the signatures are the client's and the representative's own. Report signatures the way the review's report format says.",
    "Its run-time verification uses fetch_uscis_page. Rely on the uscis.gov pages you already fetched in this run, and fetch only what you have not yet checked.",
    "Review the documents as built: the inputs you passed to fill_uscis_form_pdf and generate_document and the pages render_and_qa_docx showed you. If you fix anything after this review, rebuild it, run the review's checks against the new document, and report only the final document ids, so the report describes the documents the attorney opens.",
    "Put the review's report in qaGateReport, item for item (its Report format items 1 to 13), and in qaGateResolution the blocking items you resolved, those still open, and whether the packet is filing ready. The app prints the work-product header.",
    "Its text was written for the same firm as your own skill text, and the FIRM IDENTITY section in your instructions applies to it in the same way.",
  ],
});
