// The keys a skill module (skills/<name>.ts) uses to ask for extra tools
// beyond submit_report. Kept in its own client-safe file, apart from the
// server-only implementations in tools.ts, so skill modules (and the UI
// catalog derived from them) can name tools without importing any server
// code. tools.ts's TOOL_REGISTRY is typed Record<ToolKey, SkillTool>, so a
// key added here without an implementation there fails the typecheck.
//
// A key is not necessarily the name the model sees: generate_docx_i130 is
// exposed to the model as "generate_docx" (see TOOL_REGISTRY in tools.ts).
// These are client tools the app executes; the Anthropic-hosted web tools
// are not keys here but a skill module's `serverTools` (server-tools.ts).
export const TOOL_KEYS = [
  // Live fetch of an allowlisted government page (uscis.gov, justice.gov,
  // travel.state.gov); every call is written to the run's verification log.
  "fetch_uscis_page",
  // Generic, firm-neutral Word builder (src/services/docx-generator/templates/
  // make_document.py) from a structured spec (document-spec.ts): any drafted
  // document a skill delivers (declaration, brief, memo, question set).
  "generate_document",
  // i130-expedite-build's letter generator (assets/make_expedite_letter.py),
  // exposed to the model as "generate_docx".
  "generate_docx_i130",
  // Renders a Word document's pages as images for the model's visual
  // self-QA: one generated earlier in the run, or any clean Word file on the
  // matter. Pair it with a generator key.
  "render_and_qa_docx",
] as const;

export type ToolKey = (typeof TOOL_KEYS)[number];
