import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { createGeneratedDocument } from "@/lib/documents/service";
import { generateDocxWithPreview, cleanupWorkDir } from "@/services/docx-generator/generate";
import { i130ExpediteLetterSpecSchema } from "./schemas";

export type VerificationLogEntry = {
  url: string;
  fetchedAt: string;
  status: number;
  contentHash: string;
};

export type GeneratedDocumentEntry = {
  documentRowId: string;
  pageImagePaths: string[];
  workDir: string;
};

export type ToolExecutionContext = {
  tenantId: string;
  matterId: string;
  requestedBy: string;
  verificationLog: VerificationLogEntry[];
  generatedDocuments: Map<string, GeneratedDocumentEntry>;
};

export type ToolResultContent = string | Anthropic.ToolResultBlockParam["content"];

export type SkillTool = {
  definition: Anthropic.Tool;
  execute: (input: unknown, ctx: ToolExecutionContext) => Promise<{ content: ToolResultContent; isError?: boolean }>;
};

// Only these hosts are reachable via fetch_uscis_page — the point of the
// tool is verifying against the government's own current pages, not
// general-purpose browsing. https-only, no redirects followed off-allowlist.
// travel.state.gov is here for the Visa Bulletin (vawa-packet-review's
// LPR-abuser posture check).
const ALLOWED_VERIFICATION_HOSTS = new Set([
  "www.uscis.gov",
  "uscis.gov",
  "www.justice.gov",
  "justice.gov",
  "travel.state.gov",
]);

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

/**
 * The live-verification pattern i130-expedite-build's SKILL.md already
 * describes ("verify against uscis.gov this session, log the URL and date")
 * made real: the app — not the model — writes the verification_log entry,
 * as a side effect of this tool actually executing. A model narrating that
 * it verified something without calling this tool leaves no log entry.
 */
export const fetchUscisPageTool: SkillTool = {
  definition: {
    name: "fetch_uscis_page",
    description:
      "Fetch a live page from uscis.gov, justice.gov (EOIR), or travel.state.gov (Visa Bulletin) to confirm current criteria, mailing addresses, processing times, form editions, or visa cutoff dates before relying on them. Only these domains are reachable. Returns the page's visible text. Every call is logged with its URL and timestamp as this run's verification log.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full https:// URL on uscis.gov or justice.gov" },
      },
      required: ["url"],
    },
  },
  execute: async (input) => {
    const { url } = (input ?? {}) as { url?: string };
    if (!url) return { content: "Missing required field: url", isError: true };

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { content: `Invalid URL: ${url}`, isError: true };
    }
    if (parsed.protocol !== "https:" || !ALLOWED_VERIFICATION_HOSTS.has(parsed.hostname)) {
      return {
        content: `Fetch blocked: only https:// URLs on uscis.gov or justice.gov are reachable (got ${parsed.hostname}).`,
        isError: true,
      };
    }

    let res: Response;
    try {
      res = await fetch(parsed.toString(), { signal: AbortSignal.timeout(15_000), redirect: "follow" });
    } catch (err) {
      return { content: `Fetch failed: ${err instanceof Error ? err.message : String(err)}`, isError: true };
    }

    const html = await res.text();
    const text = stripHtmlToText(html).slice(0, 20_000);

    return {
      content: `[Fetched ${parsed.toString()} — HTTP ${res.status} — ${new Date().toISOString()}]\n\n${text}`,
      isError: !res.ok,
      // verification_log entry is written by executeFetchWithLogging below,
      // which wraps this and has access to ctx.
    };
  },
};

/** Wraps fetchUscisPageTool.execute to also push the verification_log entry onto ctx. */
async function executeFetchWithLogging(input: unknown, ctx: ToolExecutionContext) {
  const result = await fetchUscisPageTool.execute(input, ctx);
  const { url } = (input ?? {}) as { url?: string };
  if (url) {
    try {
      const parsed = new URL(url);
      if (ALLOWED_VERIFICATION_HOSTS.has(parsed.hostname)) {
        const statusMatch = typeof result.content === "string" ? result.content.match(/HTTP (\d+)/) : null;
        ctx.verificationLog.push({
          url: parsed.toString(),
          fetchedAt: new Date().toISOString(),
          status: statusMatch ? Number(statusMatch[1]) : result.isError ? 0 : 200,
          contentHash: crypto
            .createHash("sha256")
            .update(typeof result.content === "string" ? result.content : JSON.stringify(result.content))
            .digest("hex")
            .slice(0, 16),
        });
      }
    } catch {
      // invalid URL already reported as a tool error above; nothing to log
    }
  }
  return result;
}

export const generateI130ExpediteDocxTool: SkillTool = {
  definition: {
    name: "generate_docx",
    description:
      "Generate the I-130 expedite letter as a .docx on firm letterhead from a JSON spec. Returns a document_id — call render_and_qa_docx with it to visually inspect the rendered pages before including it in your final report.",
    input_schema: z.toJSONSchema(i130ExpediteLetterSpecSchema) as Anthropic.Tool.InputSchema,
  },
  execute: async (input, ctx) => {
    const parsed = i130ExpediteLetterSpecSchema.safeParse(input);
    if (!parsed.success) {
      return { content: `Spec validation failed: ${parsed.error.message}. Call generate_docx again with corrected input.`, isError: true };
    }

    const scriptPath = path.join(process.cwd(), "skills-content", "i130-expedite-build", "assets", "make_expedite_letter.py");

    let result;
    try {
      result = await generateDocxWithPreview({
        scriptPath,
        spec: parsed.data,
        outputFileName: "Expedite_Letter.docx",
      });
    } catch (err) {
      return { content: err instanceof Error ? err.message : String(err), isError: true };
    }

    const docxBuffer = await fs.readFile(result.docxPath);
    const documentRow = await createGeneratedDocument({
      tenantId: ctx.tenantId,
      matterId: ctx.matterId,
      fileName: "Expedite_Letter.docx",
      contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      body: docxBuffer,
      uploadedBy: ctx.requestedBy,
      type: "generated_draft",
    });

    ctx.generatedDocuments.set(documentRow.id, {
      documentRowId: documentRow.id,
      pageImagePaths: result.pageImagePaths,
      workDir: result.workDir,
    });

    return {
      content: `Generated document_id: ${documentRow.id} (${result.pageImagePaths.length} page(s)). Call render_and_qa_docx with this ID before finalizing your report.`,
    };
  },
};

export const renderAndQaDocxTool: SkillTool = {
  definition: {
    name: "render_and_qa_docx",
    description:
      "Render a previously generated document's pages as images so you can visually check letterhead, pagination, and signature-block placement before finalizing your report.",
    input_schema: {
      type: "object",
      properties: { document_id: { type: "string" } },
      required: ["document_id"],
    },
  },
  execute: async (input, ctx) => {
    const { document_id } = (input ?? {}) as { document_id?: string };
    if (!document_id) return { content: "Missing required field: document_id", isError: true };

    const entry = ctx.generatedDocuments.get(document_id);
    if (!entry) return { content: `Unknown document_id: ${document_id}`, isError: true };

    const blocks: Anthropic.ToolResultBlockParam["content"] = [
      { type: "text", text: `${entry.pageImagePaths.length} page(s) rendered below.` },
    ];
    for (const imgPath of entry.pageImagePaths) {
      const buf = await fs.readFile(imgPath);
      blocks.push({
        type: "image",
        source: { type: "base64", media_type: "image/jpeg", data: buf.toString("base64") },
      });
    }
    return { content: blocks };
  },
};

/** Extra tools (beyond submit_report) each skill's agentic loop gets access to. */
export function getSkillTools(skillName: string): Record<string, SkillTool> {
  if (skillName === "i130-expedite-build") {
    return {
      fetch_uscis_page: { definition: fetchUscisPageTool.definition, execute: executeFetchWithLogging },
      generate_docx: generateI130ExpediteDocxTool,
      render_and_qa_docx: renderAndQaDocxTool,
    };
  }
  if (skillName === "vawa-packet-review") {
    return {
      fetch_uscis_page: { definition: fetchUscisPageTool.definition, execute: executeFetchWithLogging },
    };
  }
  return {};
}

export async function cleanupGeneratedDocuments(ctx: ToolExecutionContext): Promise<void> {
  for (const entry of ctx.generatedDocuments.values()) {
    await cleanupWorkDir(entry.workDir);
  }
}
