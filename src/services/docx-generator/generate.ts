import "server-only";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);

/**
 * Runs on the worker image (Node + Python3 + LibreOffice + poppler-utils —
 * see README.md "Deployment (Fly.io)"), not on this Windows dev machine or
 * the Next.js app image. If python3/soffice/pdftoppm aren't on PATH, these
 * functions fail with a clear ENOENT-derived message rather than hanging.
 */

export type DocxGenerationResult = {
  workDir: string;
  docxPath: string;
  pdfPath: string;
  pageImagePaths: string[];
};

/**
 * Runs a skill's bundled Python generator script (e.g.
 * skills-content/i130-expedite-build/assets/make_expedite_letter.py)
 * against a JSON spec, in a fresh temp directory. The script itself
 * enforces the ASCII gate and required-field checks — we don't duplicate
 * that validation here, we just surface its stderr on failure.
 */
export async function runPythonDocxGenerator(params: {
  scriptPath: string;
  spec: Record<string, unknown>;
  outputFileName: string;
}): Promise<{ workDir: string; docxPath: string }> {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "docxgen-"));
  const specPath = path.join(workDir, "spec.json");
  const docxPath = path.join(workDir, params.outputFileName);

  await fs.writeFile(specPath, JSON.stringify(params.spec, null, 2), "utf-8");

  try {
    await execFileAsync("python3", [params.scriptPath, specPath, docxPath], {
      cwd: workDir,
      timeout: 60_000,
    });
  } catch (err) {
    throw new Error(`Python docx generator failed: ${describeExecError(err)}`);
  }

  return { workDir, docxPath };
}

/**
 * Converts a docx to PDF via headless LibreOffice. Uses a per-job
 * UserInstallation profile directory — concurrent jobs sharing the default
 * profile collide on lock files and can silently corrupt or hang the
 * conversion (a well-known LibreOffice headless gotcha).
 */
export async function convertDocxToPdf(workDir: string, docxPath: string): Promise<string> {
  const profileDir = path.join(workDir, "lo-profile");
  await fs.mkdir(profileDir, { recursive: true });
  const profileUrl = pathToFileURL(profileDir).toString();

  try {
    await execFileAsync(
      "soffice",
      [
        "--headless",
        `-env:UserInstallation=${profileUrl}`,
        "--convert-to",
        "pdf",
        "--outdir",
        workDir,
        docxPath,
      ],
      { timeout: 60_000 }
    );
  } catch (err) {
    throw new Error(`LibreOffice conversion failed: ${describeExecError(err)}`);
  }

  const pdfPath = path.join(workDir, `${path.basename(docxPath, path.extname(docxPath))}.pdf`);
  await fs.access(pdfPath).catch(() => {
    throw new Error(`LibreOffice did not produce the expected output at ${pdfPath}`);
  });
  return pdfPath;
}

/** Rasterizes each PDF page to a JPEG for the model's visual self-QA step. */
export async function rasterizePdfPages(workDir: string, pdfPath: string): Promise<string[]> {
  const prefix = path.join(workDir, "page");
  try {
    await execFileAsync("pdftoppm", ["-jpeg", "-r", "100", pdfPath, prefix], { timeout: 60_000 });
  } catch (err) {
    throw new Error(`pdftoppm rasterization failed: ${describeExecError(err)}`);
  }

  const files = await fs.readdir(workDir);
  return files
    .filter((f) => f.startsWith("page") && f.endsWith(".jpg"))
    .sort()
    .map((f) => path.join(workDir, f));
}

export async function cleanupWorkDir(workDir: string): Promise<void> {
  await fs.rm(workDir, { recursive: true, force: true });
}

function describeExecError(err: unknown): string {
  if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
    return "required binary not found on PATH (python3/soffice/pdftoppm must be installed on the worker image)";
  }
  if (err instanceof Error) {
    const withOutput = err as Error & { stderr?: string; stdout?: string };
    return withOutput.stderr?.trim() || withOutput.stdout?.trim() || err.message;
  }
  return String(err);
}

/** Convenience: run the full generate -> convert -> rasterize pipeline. */
export async function generateDocxWithPreview(params: {
  scriptPath: string;
  spec: Record<string, unknown>;
  outputFileName: string;
}): Promise<DocxGenerationResult> {
  const { workDir, docxPath } = await runPythonDocxGenerator(params);
  const pdfPath = await convertDocxToPdf(workDir, docxPath);
  const pageImagePaths = await rasterizePdfPages(workDir, pdfPath);
  return { workDir, docxPath, pdfPath, pageImagePaths };
}

export function uniqueTempName(base: string, ext: string): string {
  return `${base}-${crypto.randomUUID()}${ext}`;
}
