import "server-only";
import path from "node:path";
import crypto from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import { createGeneratedDocument, getMatterDocument } from "@/lib/documents/service";
import { getObjectBytes } from "@/lib/s3";
import { detectFileKind } from "@/lib/documents/file-kind";
import { isWordprocessingDocument } from "@/lib/documents/ooxml";
import {
  generateDocxWithPreview,
  renderDocxToImages,
  readGeneratedFile,
  cleanupWorkDir,
  GENERIC_DOCUMENT_SCRIPT,
} from "@/services/docx-generator/generate";
import { getSkillModule } from "./skills";
import { i130ExpediteLetterSpecSchema } from "./skills/i130-expedite-build";
import { generateDocumentInputSchema } from "./document-spec";
import { SKILLS_CONTENT_DIR } from "./skill-content";
import { toJsonSchemaObject } from "./json-schema";
import type { ToolKey } from "./tool-keys";
import type { VerificationLogEntry } from "./verification-log";

export type { VerificationLogEntry } from "./verification-log";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type GeneratedDocumentEntry = {
  documentRowId: string;
  pageImagePaths: string[];
  workDir: string;
  /**
   * "generated": written by a generator tool in this run (the only ids a
   * report may name as its generated documents). "matter": an existing
   * matter document render_and_qa_docx rendered on request.
   */
  origin: "generated" | "matter";
};

export type ToolExecutionContext = {
  tenantId: string;
  matterId: string;
  requestedBy: string;
  verificationLog: VerificationLogEntry[];
  generatedDocuments: Map<string, GeneratedDocumentEntry>;
  /**
   * Images tool results may still add to the conversation. Every request
   * resends them, and the API's image rules count them with the matter's
   * attached images (see toolImageBudget in run.ts).
   */
  toolImages: { budget: number; used: number };
  /**
   * The API's 32 MB request limit, in serialized request bytes. Every
   * request resends the whole conversation, so whatever a tool result adds
   * stays in every later request. `used` is the size of the request the
   * runner would send next (measured before the tools of a turn run, see
   * run.ts); a tool that returns bulky content (page images) adds what it
   * returns and stops before `used` would pass `limit`.
   */
  requestBytes: { limit: number; used: number };
};

export type ToolResultContent = string | Anthropic.ToolResultBlockParam["content"];

export type SkillTool = {
  definition: Anthropic.Tool;
  execute: (input: unknown, ctx: ToolExecutionContext) => Promise<{ content: ToolResultContent; isError?: boolean }>;
};

// Only these hosts are reachable via fetch_uscis_page: the point of the
// tool is verifying against the government's own current pages, not
// general-purpose browsing. https only, on every hop: redirects are followed
// by hand (at most MAX_VERIFICATION_REDIRECTS), and each Location must be
// https on this list too, or the fetch stops there.
// travel.state.gov is here for the Visa Bulletin (vawa-packet-review's
// LPR-abuser posture check).
const ALLOWED_VERIFICATION_HOSTS = new Set([
  "www.uscis.gov",
  "uscis.gov",
  "www.justice.gov",
  "justice.gov",
  "travel.state.gov",
]);
const MAX_VERIFICATION_REDIRECTS = 5;
// Most of a page is markup; the model gets at most 20,000 characters of
// text anyway. Reading stops here, so an endless or huge body cannot
// exhaust the worker's memory.
const MAX_VERIFICATION_BODY_BYTES = 2 * 1024 * 1024;
const VERIFICATION_FETCH_TIMEOUT_MS = 15_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** Why a URL may not be fetched, or null when it may. */
function verificationUrlProblem(url: URL): string | null {
  if (url.protocol !== "https:") return `only https:// URLs are reachable (got ${url.protocol}//${url.hostname})`;
  if (url.username || url.password) return "URLs with credentials are not fetched";
  if (url.port && url.port !== "443") return `only the standard https port is reachable (got port ${url.port})`;
  if (!ALLOWED_VERIFICATION_HOSTS.has(url.hostname)) {
    return `only uscis.gov, justice.gov and travel.state.gov are reachable (got ${url.hostname})`;
  }
  return null;
}

/** A response body as text, reading no more than maxBytes (decompressed). */
async function readCappedBody(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: "", truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - total));
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  return { text: Buffer.concat(chunks).toString("utf-8"), truncated };
}

type VerificationFetch = {
  content: string;
  isError: boolean;
  /** What the verification log records; null when nothing was requested (bad input). */
  log: VerificationLogEntry | null;
};

/**
 * Fetches one allow-listed government page, following redirects only
 * within the allow list. The log entry names the page the content actually
 * came from (`url`), the URL the model asked for when that differs
 * (`requestedUrl`) and every hop in between (`redirects`).
 */
async function fetchVerificationPage(input: unknown): Promise<VerificationFetch> {
  const { url } = (input ?? {}) as { url?: unknown };
  if (typeof url !== "string" || !url) return { content: "Missing required field: url", isError: true, log: null };

  let current: URL;
  try {
    current = new URL(url);
  } catch {
    return { content: `Invalid URL: ${url}`, isError: true, log: null };
  }
  const firstProblem = verificationUrlProblem(current);
  if (firstProblem) return { content: `Fetch blocked: ${firstProblem}.`, isError: true, log: null };

  const requestedUrl = current.toString();
  const redirects: string[] = [];
  const logEntry = (status: number | string, extra: Partial<VerificationLogEntry> = {}): VerificationLogEntry => ({
    source: "fetch_uscis_page",
    url: current.toString(),
    ...(current.toString() !== requestedUrl ? { requestedUrl } : {}),
    ...(redirects.length ? { redirects: [...redirects] } : {}),
    fetchedAt: new Date().toISOString(),
    status,
    ...extra,
  });
  const signal = AbortSignal.timeout(VERIFICATION_FETCH_TIMEOUT_MS);

  try {
    for (let hop = 0; ; hop++) {
      const res = await fetch(current.toString(), { signal, redirect: "manual" });
      if (REDIRECT_STATUSES.has(res.status)) {
        await res.body?.cancel().catch(() => {});
        const location = res.headers.get("location");
        if (!location) {
          return { content: `Fetch failed: HTTP ${res.status} redirect with no Location.`, isError: true, log: logEntry(res.status) };
        }
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          return { content: `Fetch blocked: the page redirected to an invalid URL.`, isError: true, log: logEntry("redirect_blocked") };
        }
        const problem = verificationUrlProblem(next);
        if (problem) {
          return {
            content: `Fetch blocked: ${current.toString()} redirected to ${next.toString()}, and ${problem}. Nothing from it was read.`,
            isError: true,
            log: logEntry("redirect_blocked"),
          };
        }
        if (hop >= MAX_VERIFICATION_REDIRECTS) {
          return {
            content: `Fetch failed: more than ${MAX_VERIFICATION_REDIRECTS} redirects.`,
            isError: true,
            log: logEntry("too_many_redirects"),
          };
        }
        redirects.push(current.toString());
        current = next;
        continue;
      }

      const { text: body, truncated } = await readCappedBody(res, MAX_VERIFICATION_BODY_BYTES);
      const text = stripHtmlToText(body).slice(0, 20_000);
      const via = redirects.length ? ` (redirected from ${requestedUrl})` : "";
      const content =
        `[Fetched ${current.toString()}${via} - HTTP ${res.status} - ${new Date().toISOString()}` +
        `${truncated ? ` - only the first ${MAX_VERIFICATION_BODY_BYTES / (1024 * 1024)} MB were read` : ""}]\n\n${text}`;
      return {
        content,
        isError: !res.ok,
        log: logEntry(res.status, {
          contentHash: crypto.createHash("sha256").update(content).digest("hex").slice(0, 16),
        }),
      };
    }
  } catch (err) {
    return {
      content: `Fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      isError: true,
      log: logEntry(0),
    };
  }
}

/**
 * The live-verification pattern i130-expedite-build's SKILL.md already
 * describes ("verify against uscis.gov this session, log the URL and date")
 * made real: the app, not the model, writes the verification_log entry, as
 * a side effect of this tool actually executing (executeFetchWithLogging
 * below). A model narrating that it verified something without calling this
 * tool leaves no log entry.
 */
export const fetchUscisPageTool: SkillTool = {
  definition: {
    name: "fetch_uscis_page",
    description:
      "Fetch a live page from uscis.gov, justice.gov (EOIR), or travel.state.gov (Visa Bulletin) to confirm current criteria, mailing addresses, processing times, form editions, or visa cutoff dates before relying on them. Only these domains are reachable, and redirects are followed only within them. Returns the page's visible text. Every call is logged with its URL and timestamp as this run's verification log.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full https:// URL on uscis.gov, justice.gov or travel.state.gov" },
      },
      required: ["url"],
    },
  },
  execute: async (input) => {
    const { content, isError } = await fetchVerificationPage(input);
    return { content, isError };
  },
};

/** fetch_uscis_page as the runner calls it: also pushes the verification_log entry onto ctx. */
async function executeFetchWithLogging(input: unknown, ctx: ToolExecutionContext) {
  const { content, isError, log } = await fetchVerificationPage(input);
  if (log) ctx.verificationLog.push(log);
  return { content, isError };
}

/**
 * Stores a .docx a generator tool wrote as a generated_draft Document on the
 * matter (S3 + documents row, queued for text extraction) and keeps its
 * rendered pages on ctx for render_and_qa_docx. Returns the new document id.
 */
async function storeGeneratedDocx(
  ctx: ToolExecutionContext,
  generated: { docxPath: string; pageImagePaths: string[]; workDir: string },
  fileName: string
): Promise<string> {
  const docxBuffer = await readGeneratedFile(generated.docxPath);
  const documentRow = await createGeneratedDocument({
    tenantId: ctx.tenantId,
    matterId: ctx.matterId,
    fileName,
    contentType: DOCX_MIME,
    body: docxBuffer,
    uploadedBy: ctx.requestedBy,
    type: "generated_draft",
  });
  ctx.generatedDocuments.set(documentRow.id, {
    documentRowId: documentRow.id,
    pageImagePaths: generated.pageImagePaths,
    workDir: generated.workDir,
    origin: "generated",
  });
  return documentRow.id;
}

/**
 * Builds a skill's "write the .docx from a JSON spec" tool around a Python
 * generator script bundled with that skill (skills-content/<skill>/assets/
 * or scripts/). The script is run on the worker image via
 * generateDocxWithPreview (python3 + soffice + pdftoppm; see
 * src/services/docx-generator/generate.ts), the result is stored as a
 * generated_draft Document on the matter, and its rendered pages are kept
 * on ctx for render_and_qa_docx. Without those binaries on PATH the tool
 * returns a clear "binary not found" tool error instead of a document.
 */
export function createDocxGeneratorTool(params: {
  /** The name the model sees and calls. */
  toolName: string;
  description: string;
  /** Validates the model's spec before the script runs; also the tool's input_schema. */
  specSchema: z.ZodType<Record<string, unknown>>;
  /** Path to the generator script, relative to skills-content/. */
  scriptPath: string;
  outputFileName: string;
}): SkillTool {
  return {
    definition: {
      name: params.toolName,
      description: params.description,
      input_schema: toJsonSchemaObject(params.specSchema) as Anthropic.Tool.InputSchema,
    },
    execute: async (input, ctx) => {
      const parsed = params.specSchema.safeParse(input);
      if (!parsed.success) {
        return {
          content: `Spec validation failed: ${parsed.error.message}. Call ${params.toolName} again with corrected input.`,
          isError: true,
        };
      }

      let result;
      try {
        result = await generateDocxWithPreview({
          scriptPath: path.join(SKILLS_CONTENT_DIR, params.scriptPath),
          spec: parsed.data,
          outputFileName: params.outputFileName,
        });
      } catch (err) {
        return { content: err instanceof Error ? err.message : String(err), isError: true };
      }

      const documentId = await storeGeneratedDocx(ctx, result, params.outputFileName);
      return {
        content: `Generated document_id: ${documentId} (${result.pageImagePaths.length} page(s)). Call render_and_qa_docx with this ID before finalizing your report.`,
      };
    },
  };
}

export const generateI130ExpediteDocxTool: SkillTool = createDocxGeneratorTool({
  toolName: "generate_docx",
  description:
    "Generate the I-130 expedite letter as a .docx on firm letterhead from a JSON spec. Returns a document_id — call render_and_qa_docx with it to visually inspect the rendered pages before including it in your final report.",
  specSchema: i130ExpediteLetterSpecSchema,
  scriptPath: "i130-expedite-build/assets/make_expedite_letter.py",
  outputFileName: "Expedite_Letter.docx",
});

/**
 * A model-proposed file name made safe for the documents list and the S3
 * key it becomes part of: printable ASCII letters, digits, spaces and
 * . _ - ( ) only, no leading dots, always ending in .docx.
 */
export function safeDocxFileName(raw: string): string {
  const base = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\.docx$/i, "")
    .replace(/[^A-Za-z0-9 ._()-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+|[\s.]+$/g, "")
    .slice(0, 100)
    .trim();
  return `${base || "Document"}.docx`;
}

/**
 * The generic drafting tool: any skill whose deliverable is a Word document
 * (declaration, brief, bench memo, question set, letter) describes it as a
 * structured spec (document-spec.ts) and this renders it with the
 * firm-neutral builder templates/make_document.py. Same storage and
 * self-QA path as the per-skill generators above.
 */
export const generateDocumentTool: SkillTool = {
  definition: {
    name: "generate_document",
    description:
      "Build a Word (.docx) document from a structured spec and save it to the matter's documents. Call this when the deliverable is a drafted document (declaration, brief, memo, letter, pleading, question set): put the complete text in the spec, section by section, as it should read when filed or sent. " +
      "Defaults: US Letter, 1 inch margins, Times New Roman 12 pt, justified body text with a 0.5 inch first-line indent, centered page numbers; set line_spacing 2 for double-spaced court filings. Inline **bold**, *italic*, __underline__. " +
      "Never invent a fact, date, exhibit, quotation, or citation to fill the document; where something is missing, write a bracketed placeholder such as [CONFIRM: date of entry]. " +
      "Returns a document_id. Then call render_and_qa_docx with it to look at the pages; if anything is wrong, call generate_document again with a corrected spec (each call saves a new document) and report only the final document_id.",
    input_schema: toJsonSchemaObject(generateDocumentInputSchema) as Anthropic.Tool.InputSchema,
  },
  execute: async (input, ctx) => {
    const parsed = generateDocumentInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        content: `Spec validation failed: ${parsed.error.message}. Call generate_document again with corrected input.`,
        isError: true,
      };
    }
    const fileName = safeDocxFileName(parsed.data.file_name);

    let result;
    try {
      result = await generateDocxWithPreview({
        scriptPath: GENERIC_DOCUMENT_SCRIPT,
        spec: parsed.data.spec,
        outputFileName: fileName,
      });
    } catch (err) {
      return { content: err instanceof Error ? err.message : String(err), isError: true };
    }

    const documentId = await storeGeneratedDocx(ctx, result, fileName);
    return {
      content:
        `Generated document_id: ${documentId}, saved as "${fileName}" (${result.pageImagePaths.length} page(s)). ` +
        "Call render_and_qa_docx with this document_id to check the pages before you finalize your report.",
    };
  },
};

// Page images one render_and_qa_docx call returns at most; the model asks
// for further ranges with first_page / last_page.
const MAX_PAGES_PER_RENDER = 20;
// Largest stored Word file render_and_qa_docx will download and convert.
const MAX_RENDER_DOCX_BYTES = 50 * 1024 * 1024;
// JSON around one page in a request (its "Page N of M" text block and the
// image block's fields), on top of the base64 data itself.
const RENDERED_PAGE_JSON_OVERHEAD_BYTES = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Finds a document's rendered pages: one generated earlier in this run, or
 * any clean Word document on the matter (rendered now, and kept on ctx for
 * cleanup and later calls). Returns an error string the model can act on
 * instead of throwing.
 */
async function pagesForDocument(
  documentId: string,
  ctx: ToolExecutionContext
): Promise<GeneratedDocumentEntry | string> {
  const known = ctx.generatedDocuments.get(documentId);
  if (known) return known;
  if (!UUID.test(documentId)) return `Unknown document_id: ${documentId}`;

  const doc = await getMatterDocument(ctx.tenantId, ctx.matterId, documentId);
  if (!doc) return `Unknown document_id: ${documentId} (no document with that id on this matter)`;
  if (detectFileKind({ mimeType: doc.mimeType, fileName: doc.fileName }).kind !== "docx") {
    return `Document ${documentId} ("${doc.fileName}") is not a Word document; only .docx files can be rendered.`;
  }
  if (doc.malwareScanStatus !== "clean") {
    return `Document ${documentId} ("${doc.fileName}") has not passed the malware scan (status: ${doc.malwareScanStatus}), so it is not rendered.`;
  }

  let bytes: Buffer;
  try {
    // The version the malware scan read, never bytes written to the key since.
    bytes = await getObjectBytes({
      bucket: doc.s3Bucket,
      key: doc.s3Key,
      versionId: doc.s3VersionId,
      maxBytes: MAX_RENDER_DOCX_BYTES,
    });
  } catch (err) {
    return `Could not read ${doc.fileName}: ${err instanceof Error ? err.message : String(err)}`;
  }
  // LibreOffice picks its import filter from the content, not the name, so
  // only a package that declares itself a Word document is rendered.
  if (
    detectFileKind({ bytes, mimeType: doc.mimeType, fileName: doc.fileName }).kind !== "docx" ||
    !isWordprocessingDocument(bytes)
  ) {
    return `Document ${documentId} ("${doc.fileName}") is named as a Word document but its content is not a .docx (WordprocessingML) package, so it is not rendered.`;
  }
  let rendered;
  try {
    rendered = await renderDocxToImages({ docxBytes: bytes, fileName: doc.fileName });
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  const entry: GeneratedDocumentEntry = {
    documentRowId: doc.id,
    pageImagePaths: rendered.pageImagePaths,
    workDir: rendered.workDir,
    origin: "matter",
  };
  ctx.generatedDocuments.set(doc.id, entry);
  return entry;
}

export const renderAndQaDocxTool: SkillTool = {
  definition: {
    name: "render_and_qa_docx",
    description:
      "Render a Word document's pages as images so you can check layout before finalizing: caption and headings, pagination, spacing, tables, and that the signature block is not stranded on its own page. " +
      "Takes a document_id returned by a generator tool earlier in this run, or the id of a Word document already on the matter. " +
      `Returns at most ${MAX_PAGES_PER_RENDER} pages per call; use first_page / last_page for the rest. Page images are limited per run, so render only the pages you need.`,
    input_schema: {
      type: "object",
      properties: {
        document_id: { type: "string" },
        first_page: { type: "integer", minimum: 1, description: "First page to render (default 1)." },
        last_page: { type: "integer", minimum: 1, description: "Last page to render (default: as many as fit)." },
      },
      required: ["document_id"],
    },
  },
  execute: async (input, ctx) => {
    const { document_id, first_page, last_page } = (input ?? {}) as {
      document_id?: unknown;
      first_page?: unknown;
      last_page?: unknown;
    };
    if (typeof document_id !== "string" || !document_id) {
      return { content: "Missing required field: document_id", isError: true };
    }

    const entry = await pagesForDocument(document_id.trim(), ctx);
    if (typeof entry === "string") return { content: entry, isError: true };

    const total = entry.pageImagePaths.length;
    if (total === 0) return { content: "The document rendered to zero pages.", isError: true };
    const first = Number.isInteger(first_page) ? Math.max(1, first_page as number) : 1;
    if (first > total) return { content: `The document has ${total} page(s); first_page ${first} is past the end.`, isError: true };
    const requestedLast = Number.isInteger(last_page) ? Math.min(total, last_page as number) : total;
    if (requestedLast < first) return { content: "last_page is before first_page.", isError: true };

    const remaining = ctx.toolImages.budget - ctx.toolImages.used;
    if (remaining <= 0) {
      return {
        content: `The document has ${total} page(s), but no more page images can be shown in this run (limit ${ctx.toolImages.budget}). Rely on the pages already rendered.`,
        isError: true,
      };
    }
    const lastByCount = Math.min(requestedLast, first + MAX_PAGES_PER_RENDER - 1, first + remaining - 1);

    // Each image stays in every later request of the run, so stop before
    // the request would pass the API's size limit.
    const blocks: Anthropic.ToolResultBlockParam["content"] = [];
    let last = first - 1;
    let stoppedBySize = false;
    for (let page = first; page <= lastByCount; page++) {
      const data = (await readGeneratedFile(entry.pageImagePaths[page - 1])).toString("base64");
      const cost = data.length + RENDERED_PAGE_JSON_OVERHEAD_BYTES;
      if (ctx.requestBytes.used + cost > ctx.requestBytes.limit) {
        stoppedBySize = true;
        break;
      }
      ctx.requestBytes.used += cost;
      blocks.push({ type: "text", text: `Page ${page} of ${total}:` });
      blocks.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
      last = page;
    }
    if (last < first) {
      return {
        content:
          `The document has ${total} page(s), but the conversation is too close to the API's request size limit to show another page image. ` +
          "Rely on the pages already rendered, and finish without rendering more.",
        isError: true,
      };
    }
    ctx.toolImages.used += last - first + 1;

    const notes = [`The document has ${total} page(s); pages ${first}-${last} are shown below.`];
    if (stoppedBySize) {
      notes.push(
        `The render stopped at page ${last} because the conversation is close to the API's request size limit; do not render more pages in this run.`
      );
    } else if (last < requestedLast) {
      notes.push(
        last - first + 1 === MAX_PAGES_PER_RENDER && last < first + remaining - 1
          ? `Call again with first_page ${last + 1} for the rest.`
          : `The run's page-image limit stopped the render at page ${last}; ${Math.max(0, remaining - (last - first + 1))} image(s) remain for this run.`
      );
    }
    return { content: [{ type: "text", text: notes.join(" ") }, ...blocks] };
  },
};

/**
 * Every extra tool a skill can ask for, by key (see ./tool-keys.ts). A skill
 * module lists the keys it needs in its `tools` array; getSkillTools
 * resolves them here. Typed Record<ToolKey, SkillTool> so every key in
 * TOOL_KEYS must have an implementation. One entry per line, alphabetical.
 */
const TOOL_REGISTRY: Record<ToolKey, SkillTool> = {
  fetch_uscis_page: { definition: fetchUscisPageTool.definition, execute: executeFetchWithLogging },
  generate_document: generateDocumentTool,
  generate_docx_i130: generateI130ExpediteDocxTool,
  render_and_qa_docx: renderAndQaDocxTool,
};

/** Tool keys whose results contain images (they count toward the API's per-request image rules). */
export const IMAGE_RETURNING_TOOL_KEYS: readonly ToolKey[] = ["render_and_qa_docx"];

/**
 * Extra tools (beyond submit_report) a skill's agentic loop gets, keyed by
 * the model-facing tool name (what tool_use.name will be), in the order the
 * skill module lists them. Throws for an unregistered skill.
 */
export function getSkillTools(skillName: string): Record<string, SkillTool> {
  const skill = getSkillModule(skillName);
  const resolved: Record<string, SkillTool> = {};
  for (const key of skill.tools) {
    const tool = TOOL_REGISTRY[key];
    if (!tool) throw new Error(`Skill "${skillName}" asks for unknown tool key "${key}"`);
    const toolName = tool.definition.name;
    if (toolName === "submit_report" || resolved[toolName]) {
      throw new Error(
        `Skill "${skillName}" resolves two tools to the model-facing name "${toolName}"; each tool a skill uses needs a distinct name`
      );
    }
    resolved[toolName] = tool;
  }
  return resolved;
}

export async function cleanupGeneratedDocuments(ctx: ToolExecutionContext): Promise<void> {
  for (const entry of ctx.generatedDocuments.values()) {
    await cleanupWorkDir(entry.workDir);
  }
}
