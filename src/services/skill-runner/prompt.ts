import type { matters, documents } from "@/db/schema";

/**
 * System prompt = the skill's own SKILL.md content, verbatim, plus the
 * tenant's active PracticeProfile rendered as Markdown. Every one of the
 * firm's skills already instructs itself to "read PRACTICE_PROFILE.md
 * first" — this is that instruction satisfied literally, by putting the
 * profile directly in context rather than requiring a separate file-read
 * tool call.
 */
export function buildSystemPrompt(
  skillMarkdown: string,
  practiceProfileMarkdown: string | null,
  referenceFiles: { path: string; content: string }[] = []
): string {
  const referenceSection = referenceFiles.length
    ? "\n\n---\n\n" + referenceFiles.map((f) => `# ${f.path}\n\n${f.content}`).join("\n\n---\n\n")
    : "";

  return [
    skillMarkdown,
    referenceSection,
    "\n\n---\n\n",
    "# PRACTICE_PROFILE.md\n\n",
    practiceProfileMarkdown ??
      "No practice profile has been confirmed yet for this firm. Apply *standard* posture across the board, note that assumption explicitly in your output, and flag that the firm should complete its practice profile setup.",
  ].join("");
}

type Matter = typeof matters.$inferSelect;
type Document = typeof documents.$inferSelect;

/**
 * Context = matter data + document text, fed directly rather than through
 * a retrieval step — case files at this scale (well under a few hundred KB)
 * don't need a RAG pipeline.
 */
export function buildUserContext(matter: Matter, matterDocuments: Document[], attorneyNote?: string | null): string {
  const lines: string[] = [];

  if (attorneyNote?.trim()) {
    lines.push("## Attorney's note", attorneyNote.trim(), "");
  }

  lines.push(`## Matter`);
  lines.push(`- Case type: ${matter.caseType}`);
  lines.push(`- Status: ${matter.status}`);
  if (matter.venue) lines.push(`- Venue: ${matter.venue}`);
  if (matter.circuit) lines.push(`- Circuit: ${matter.circuit}`);
  if (matter.court) lines.push(`- Court: ${matter.court}`);
  if (matter.ntaDate) lines.push(`- NTA date: ${matter.ntaDate}`);
  if (matter.oneYearClockDate) lines.push(`- One-year clock date: ${matter.oneYearClockDate}`);
  if (matter.nextHearingDate) lines.push(`- Next hearing date: ${matter.nextHearingDate}`);
  lines.push("");

  if (matterDocuments.length === 0) {
    lines.push("## Documents\n\nNo documents have been uploaded to this matter yet.");
  } else {
    lines.push("## Documents");
    for (const doc of matterDocuments) {
      lines.push(`\n### ${doc.fileName} (${doc.type}, v${doc.version})`);
      lines.push(doc.extractedText?.trim() ? doc.extractedText : "[No extracted text available for this document yet.]");
    }
  }

  return lines.join("\n");
}
