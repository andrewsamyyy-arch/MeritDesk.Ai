# Adding a skill to the Skill Runner

This is the exact recipe for wiring one of the firm's skills into the app.
Follow it literally. A skill is a self-contained change: you create files
that belong to that skill, and in at most two shared registries
(`skills/index.ts`, and `views/index.ts` if the skill gets a dedicated view)
you add one import line and one entry. You never edit `run.ts`,
`schemas.ts`, `SkillRunPanel.tsx`, `seed-skills.ts`, or another skill's files.

All paths below are relative to the repo root.

## 0. Checklist

For a skill named `<name>` (kebab-case, exactly the directory name under
`skills-content/`):

| # | File | Action | Required |
|---|------|--------|----------|
| 1 | `skills-content/<name>/SKILL.md` (+ `references/`, `assets/`, `scripts/`) | already present; do not edit | yes |
| 2 | `src/services/skill-runner/skills/<name>.ts` | create (the SkillModule) | yes |
| 3 | `src/services/skill-runner/skills/index.ts` | add 1 import line + 1 array entry | yes |
| 4 | `src/app/(app)/matters/[matterId]/views/<name>.tsx` | create (dedicated report view) | recommended |
| 5 | `src/app/(app)/matters/[matterId]/views/index.ts` | add 1 import line + 1 map entry | only with 4 |
| 6 | `src/services/skill-runner/tool-keys.ts` + `tools.ts` | add a tool key + implementation | only if the skill needs a tool that does not exist yet |
| 7 | run `npm run db:seed-skills` | inserts the skill's next version | yes, against each database |

Insert every registry line in **alphabetical order by skill name**, so two
skills added on parallel branches land on different lines.

## 1. Skill content (`skills-content/<name>/`)

`skills-content/` holds the canonical copy of every firm skill, taken
byte-for-byte from the firm's two Claude plugins (eoir-court-practice and
uscis-affirmative-practice). Do not edit SKILL.md or its references to make
the app work; adapt the app side instead. If the SKILL.md itself is wrong,
that is a change to the firm's plugin, made there first and copied here.

What the runner does with the directory (`src/services/skill-runner/skill-content.ts`):

- `SKILL.md` is the system prompt, verbatim (stored per version in
  `skill_definitions.skill_markdown` by the seed script).
- Every `references/*.md` file is inlined after SKILL.md, sorted by file
  name, each under a `# references/<file>.md` heading. Only `.md` files
  directly in `references/` are inlined. Nothing in `assets/` or `scripts/`
  is sent to the model.
- The tenant's active Practice Profile (rendered Markdown) is appended
  as `# PRACTICE_PROFILE.md`, then the tenant's `# FIRM IDENTITY` section
  last (see 2.8). `skills-content/_shared/PRACTICE_PROFILE.template.md`
  is the plugin's blank template, kept for reference only; the app does not
  read it.
- Line endings are normalized to LF before prompting and hashing.

There is no file-read tool. When a SKILL.md says "read references/x.md",
that file is already in the prompt. When it says to build a Word file
(python-docx, "save the .docx") or to "render with soffice", give the skill
`generate_document` and `render_and_qa_docx` (2.3); when it says "run
assets/foo.py" for a firm-specific generator, wrap that script as its own
tool (step 6). When it says `web_search` / `web_fetch`, give it
`serverTools` (2.4).

Before wiring, confirm the copy is free of the encoding artifacts earlier
exports had (double-encoded non-breaking spaces and dashes, which show up
as an A-circumflex, or an a-circumflex followed by a euro sign). In bash:

```bash
LC_ALL=C grep -rlE $'\xc3\x82|\xc3\xa2\xe2\x82\xac' skills-content/<name>   # must print nothing
```

## 2. The SkillModule (`src/services/skill-runner/skills/<name>.ts`)

The interface (from `src/services/skill-runner/skills/types.ts`):

```ts
export type SkillCategory = "asylum" | "eoir" | "uscis" | "general";
export type SkillKind = "review" | "build" | "research";

export type SkillModule<TSchema extends z.ZodType = z.ZodType> = {
  name: string;                       // === skills-content/<name>/ directory name
  label: string;                      // button text, e.g. "Run packet review"
  category: SkillCategory;            // button group on the matter page
  kind: SkillKind;
  description: string;                // one sentence; button tooltip
  outputSchema: TSchema;              // submit_report input schema (see 2.1)
  extractEscalationFlags(output: z.infer<TSchema>): string[];   // see 2.2
  tools: readonly ToolKey[];          // extra tools beyond submit_report (see 2.3)
  serverTools?: readonly ServerToolConfig[];  // web_search / web_fetch, run by the API (see 2.4)
  maxTokens?: number;                 // per-turn output cap; default 64000, max 128000 (see 2.5)
  maxIterations?: number;             // model requests per run; default 12, max 40 (see 2.5)
  needsNote?: boolean;                // show a case-note textarea for this skill
  notePlaceholder?: string;           // that textarea's placeholder
  applicableCaseTypes?: readonly MatterCaseType[];  // omit = any matter
};

export type ServerToolName = "web_search" | "web_fetch";
export type ServerToolConfig =
  | ServerToolName
  | {
      name: ServerToolName;
      allowedDomains?: readonly string[];  // bare hostnames; web_search entries may add a path
      blockedDomains?: readonly string[];  // never together with allowedDomains
      maxUses?: number;                    // per API request (1-50); defaults 8 and 8
      maxContentTokens?: number;           // web_fetch only; default 30000
    };
```

`MatterCaseType` is one of the values in `src/lib/matters/case-types.ts`:
`asylum_affirmative`, `asylum_defensive`, `withholding_cat`, `cancellation`,
`vawa`, `i130`, `i90`. It only de-emphasizes the button on matters of other
types; it never blocks a run. If a skill needs a case type that does not
exist, add it to that file (one line) rather than leaving the field off.

Choosing the fields:

- `category`: `eoir` for Immigration Court / BIA work (pleadings, motions,
  merits briefs, bench memos, direct exam, filing compliance, fee packets);
  `uscis` for USCIS filings (I-130, AOS, I-90, VAWA); `asylum` for asylum
  skills used in both forums and for Asylum Office interview work;
  `general` for skills that are not tied to a case type (orthography-check).
- `kind`: `review` if the skill audits something that exists (a packet, a
  motion, a filing); `build` if it drafts or assembles something new (a
  letter, a declaration, a brief, a packet); `research` if its product is
  sources or authorities (country-conditions-research,
  legal-argument-research).
- `label`: imperative, starting with "Run" for reviews and "Build" or
  "Draft" for builds, matching the existing buttons.
- `description`: one plain sentence saying what the skill produces. Take it
  from the SKILL.md frontmatter `description` or the plugin README; do not
  invent claims.
- `needsNote`: true only when the SKILL.md's first step asks the attorney
  for facts that will not be in the uploaded documents. Write the
  placeholder as "Case note for <label> (optional): <what to include>."

Template (copy this, then fill it in):

```ts
import { z } from "zod";
import { defineSkill } from "./types";

// Mirrors skills-content/<name>/SKILL.md "<exact output heading>", items 1-N.
export const <camelName>OutputSchema = z.object({
  // one key per numbered output item, in SKILL.md order (see 2.1)
});
export type <PascalName>Output = z.infer<typeof <camelName>OutputSchema>;

export const <camelName> = defineSkill({
  name: "<name>",
  label: "Run <thing>",
  category: "uscis",
  kind: "review",
  description: "<one sentence>",
  outputSchema: <camelName>OutputSchema,
  extractEscalationFlags: (output) => output.escalationFlags,
  tools: [],
  applicableCaseTypes: ["i90"],
});
```

Hard rules for this file:

- Import only `zod`, `./types`, and types. **Never** import `tools.ts`,
  `run.ts`, `@/db/*`, `@/lib/*` services, or anything with `"server-only"`.
  The registry is loaded by the seed script under plain Node and its
  catalog feeds the browser UI.
- Always wrap the object in `defineSkill(...)`. It keeps `name` as a literal
  type, which is how `SupportedSkillName` and `SkillOutput<"<name>">` work.
- `name` must not collide with an existing skill; the registry throws at
  import time if two modules share a name.

### 2.1 How `outputSchema` must mirror the SKILL.md output section

The model returns its result by calling a `submit_report` tool whose
`input_schema` is `z.toJSONSchema(outputSchema)`; the runner rejects any
call that fails `outputSchema.safeParse` and asks the model to retry. The
schema is therefore the contract, and it must say what the SKILL.md already
says, not something new.

1. Find the section that defines the deliverable: its heading is usually
   "Output format", "Report format", "Output", "Deliverables", "SECTION n.
   OUTPUT", or, in skills like eoir-motion-self-review and
   eoir-filing-compliance, the report template inside the "Report" /
   "Write the report" step. Quote that heading exactly in the comment line
   above the schema.
2. **One top-level key per numbered (or bulleted) item, in the same order.**
   The key is the item's bold title in camelCase: "Element scorecard" ->
   `elementScorecard`, "Bars & escalation flags" -> `barsAndEscalationFlags`.
   Do not merge, split, rename, or reorder items, and do not add keys the
   section does not list.
3. **Tables become arrays of objects, one property per column, in column
   order**, named from the column headers: `Element | Rating | Basis` ->
   `z.array(z.object({ element, rating, basis }))`. One exception: in a
   research skill (`serverTools`), every object describing a web source
   also carries `url` (if the table has no URL column) and `retrievedAt`
   (see the research example in 2.7).
4. **Fixed labels become `z.enum` with the SKILL.md's exact labels**
   (spaces -> underscores, case preserved): `GREEN/YELLOW/RED`,
   `BLOCKER | MATERIAL | POLISH`, `ESTABLISHED | THIN | NOT ESTABLISHED` ->
   `"NOT_ESTABLISHED"`, "Blocking -> Strongly recommended -> Optional" ->
   `"blocking" | "strongly_recommended" | "optional"`. Use `z.string()` when
   the SKILL.md gives no closed list.
5. **Lists of findings, questions, or steps become `z.array(z.string())`**
   unless the SKILL.md gives each entry named parts ("issue | location |
   recommended edit"), in which case each entry is an object with those parts.
6. **Every citation list is an array of objects with `citation: z.string()`
   and `verified: z.boolean()`** plus whatever else the SKILL.md attaches
   ("why"). `verified` is true only for authority actually confirmed in the
   run (fetched, or quoted from a bundled reference); everything else is
   false, which the UI shows as "unverified". In a skill with web tools, add
   `url: z.string().optional()` (the page the authority was confirmed on,
   exactly as retrieved), so the matter page can match it against the run's
   verification log. The skills never invent
   citations, and the schema must not pressure them to: no `min(1)` on
   citation arrays.
7. Make a field `.optional()` only where the SKILL.md says "if known", "if
   any", "where applicable", or the item clearly may not exist (e.g. a
   second ground). Use `.nullable()` for a yes/no the skill may be unable
   to determine. Everything else is required.
8. Keep the schema JSON-Schema-friendly: no `.default()`, `.transform()`,
   `.refine()`, `.preprocess()`, unions of objects, or recursive types.
   `.min()`/`.max()` on numbers and `.describe()` are fine.
9. If the deliverable is a document (letter, declaration, brief, memo,
   question set, packet), it is produced by a generator tool
   (`generate_document`, or a skill-specific `generate_docx_*`), and the
   schema carries the returned document id plus the report items that
   surround it. Never put the drafted document's text in a report field:
   the report is a structured summary, and the attorney opens the Word file.
   **Name every such field `generated<Something>DocumentId` (one id) or
   `generated<Something>DocumentIds` (an array)**, at any depth, e.g.
   `generatedDocumentId`, `generatedLetterDocumentId`. The runner rejects a
   report whose `generated...DocumentId(s)` values are not documents a
   generator tool produced in that run (a fabricated or stale id), and
   accepts an empty string, which means "no document could be generated";
   the report must then say why. A view must hide its download button when
   the id is empty (see `i130-expedite-build.tsx`).
10. Work-product headers, "plain ASCII" rules, file names, and "present the
    file" instructions in the SKILL.md are presentation, not fields. The UI
    prints the work-product header itself.

Examples to copy from: `claim-evaluation.ts` (numbered list + table),
`packet-review.ts` (nested object + priority checklist),
`vawa-packet-review.ts` (12-item output with enums and per-element defects),
`i130-expedite-build.ts` (build skill with a generated document and tools).

When a SKILL.md changes later, re-read its output section and update the
schema and view in the same change. Old runs keep rendering: the matter
page validates each stored output against the current schema and falls back
to the generic layout when it no longer matches.

### 2.2 `extractEscalationFlags`

Returns the strings stored in `skill_runs.escalation_flags`: the items the
SKILL.md routes to the supervising attorney. Use, in order of preference:
an `escalationFlags: string[]` item if the output has one
(`(output) => output.escalationFlags`); a flags item with objects
(`(output) => output.barsAndEscalationFlags.map((f) => f.flag)`); the
blocking tier of a QA report (`(output) => output.qaReport.blocking`). If
the output has none of these, return `[]`. The argument is already
validated against `outputSchema`, so no null checks are needed.

### 2.3 `tools` and the available tool keys

`tools` lists keys from `src/services/skill-runner/tool-keys.ts`. These are
client tools: the app runs them. The runner always adds `submit_report`
itself; never list it. Keys available today:

| Key | Model sees it as | What it does | Needs on the worker |
|-----|------------------|--------------|---------------------|
| `fetch_uscis_page` | `fetch_uscis_page` | Fetches an https page on uscis.gov, justice.gov (EOIR), or travel.state.gov and returns its text. Every call is written to the run's verification log by the app, not the model. | network |
| `generate_document` | `generate_document` | The generic, firm-neutral Word builder. Input `{ file_name, spec }`; the spec (`documentSpecSchema` in `src/services/skill-runner/document-spec.ts`) has a title, optional counsel block, court heading lines, caption (simple lines, or a two-column "In the Matter of" table), sections with headings and blocks (`paragraph` with style body / quote / indented, `numbered` with `start`, `bulleted`, `table`, `page_break`, `signature`, `spacer`), footer text, font, size, line spacing, page numbers, a confidentiality banner, and a `plain_ascii` gate. Defaults: Times New Roman 12, 1 inch margins, justified body, 0.5 inch first-line indent, centered page numbers. Inline `**bold**`, `*italic*`, `__underline__`. Runs `src/services/docx-generator/templates/make_document.py`, stores the .docx on the matter as a `generated_draft` document, renders page images, and returns the document_id. Use it for every drafting skill that has no generator script of its own. | python3 + python-docx, soffice, pdftoppm |
| `generate_docx_i130` | `generate_docx` | Runs `src/services/docx-generator/templates/i130-expedite/make_expedite_letter.py` (the multi-tenant copy of the skill's `assets/make_expedite_letter.py`) on the letter content the model writes, with the letterhead and signer filled in server-side from the firm identity (2.8), stores the .docx as a matter document, renders page images. i130-expedite-build only. | (as above) |
| `render_and_qa_docx` | `render_and_qa_docx` | Returns page images (at most 20 per call; `first_page` / `last_page` for more) of a document generated earlier in the run, or of any malware-clean Word document already on the matter. Use with a generator key, or alone in a review skill that must see a Word file's layout. | soffice, pdftoppm |

Use `fetch_uscis_page` for any skill whose SKILL.md has a run-time
verification step against those sites (EOIR practice manual pages live on
justice.gov and are covered). For anything wider (country conditions,
case law), give the skill the server-side web tools (2.4), not a broader
fetch tool.

A skill whose SKILL.md says to "build the .docx with python-docx", "save the
file", "convert to PDF and look at every page", or "present the file" needs
`generate_document` plus `render_and_qa_docx`. The runner adds a short
"How this app runs the skill" section to the system prompt (2.6) that maps
those instructions onto the tools, so the SKILL.md itself never changes.

Adding a new tool (only when the skill needs one that does not exist):

1. Add the key to `TOOL_KEYS` in `src/services/skill-runner/tool-keys.ts`
   (alphabetical, with a one-line comment).
2. Add the implementation to `TOOL_REGISTRY` in
   `src/services/skill-runner/tools.ts` (alphabetical). The registry is
   typed `Record<ToolKey, SkillTool>`, so a key without an implementation
   fails `tsc`.
3. For a skill's bundled Python generator, do not hand-write a tool; use
   the factory:

   ```ts
   // in tools.ts
   const generateFooDocxTool = createDocxGeneratorTool({
     toolName: "generate_docx",                       // what the model calls
     description: "Generate the <document> as a .docx from a JSON spec. Returns a document_id; call render_and_qa_docx with it before finalizing your report.",
     specSchema: fooSpecSchema,                       // zod object, exported from skills/<name>.ts
     scriptPath: "<name>/scripts/<script>.py",        // relative to skills-content/
     // or, for an adapted copy of a firm script (see 2.8):
     // templatePath: "<name>/<script>.py",           // relative to src/services/docx-generator/templates/
     // completeSpec: completeFooSpec,                // fills letterhead/signer server-side (2.8)
     outputFileName: "<File_Name>.docx",
   });
   // TOOL_REGISTRY entry: generate_docx_<short-name>: generateFooDocxTool,
   ```

   The script is invoked as `python3 <script> <spec.json> <output.docx>`
   (see `runPythonDocxGenerator` in
   `src/services/docx-generator/generate.ts`). It runs sandboxed
   (`src/services/sandbox/untrusted-exec.ts`): no network, no secrets in its
   environment, and on the worker as an unprivileged user that can write
   only its own work directory, so a generator must not fetch anything or
   read configuration from the environment. If the firm's script has a
   different command line, add a small wrapper script next to it under
   `skills-content/<name>/scripts/` rather than editing the firm's script,
   and say so in your change. Mirror the script's spec as a zod schema in
   the skill module (as `i130ExpediteLetterSpecSchema` does) and add any
   new Python dependency to `requirements.txt`. A script that hard-codes
   the firm's letterhead, signer or signature is not used as is: follow 2.8
   (an adapted copy under `templates/`, `templatePath`, `completeSpec`).
4. Two tools with the same model-facing name cannot be in one skill's
   `tools` list (`getSkillTools` throws), so each skill uses at most one
   `generate_docx_*` key.
5. A tool whose results contain images counts toward the API's per-request
   image rules together with the matter's attached images (20 images of any
   size, more only if every image is at most 2000 px per side). Add any new
   image-returning key to `IMAGE_RETURNING_TOOL_KEYS` in `tools.ts`: the
   runner then keeps `RESERVED_TOOL_IMAGE_SLOTS` free when attaching matter
   images and gives the run an image budget (`ctx.toolImages`, at most 60
   images) that the tool must respect, as `render_and_qa_docx` does. Such
   a skill also gets a smaller share of the 32 MB request for matter
   attachments, and the tool must add each image's base64 size to
   `ctx.requestBytes.used` and stop before it passes
   `ctx.requestBytes.limit`: everything a tool returns is resent with every
   later request of the run.
6. A client tool's input streams to the runner unvalidated by the API
   (the runner sets `eager_input_streaming` on every client tool), so
   `execute` must validate its input (zod `safeParse`, as
   `generate_document` does) and return `isError: true` with the message
   on a bad input.

Do not add a tool for reading the matter's uploads. Every run's first
message already carries them (`src/services/skill-runner/document-input.ts`):
PDFs and images natively, other files as extracted text, each labeled with
its file name, plus an inventory that marks anything left out as NOT
REVIEWED or EXCLUDED and tells the model to report those as not reviewed. A
schema with a field for missing evidence, open items, or review limits gives
the model a place to put them.

Python, LibreOffice, and pdftoppm exist only on the worker image
(`Dockerfile.worker`). On a dev machine without them the generator tool
returns a "binary not found" or "python3 is not installed" error to the
model as a tool error; that is expected, not a bug in the skill. The model
then reports the document as not generated (empty id, rule 2.1.9).

### 2.4 `serverTools`: web search and web fetch (research skills)

`serverTools` gives a skill Anthropic's server-side `web_search` and
`web_fetch` tools (`web_search_20260209` / `web_fetch_20260209`). The API
runs them inside the request; the app executes nothing. What the runner
does around them (`src/services/skill-runner/server-tools.ts`, `run.ts`):

- Pins both to direct calls (`allowed_callers: ["direct"]`), the
  configuration eligible for Zero Data Retention. Their default "dynamic
  filtering" runs results through Anthropic-hosted code execution, which is
  not ZDR-eligible. A fetched page therefore reaches the model unfiltered,
  capped by `maxContentTokens` (default 30000, PDFs uncapped).
- Records every URL the tools returned in the run's verification log
  (`skill_runs.verification_log`, type `VerificationLogEntry` in
  `src/services/skill-runner/verification-log.ts`): one entry per fetched
  page (`source: "web_fetch"`, `url`, `fetchedAt` from the API's
  `retrieved_at`, `title`, `contentHash`, `status` "ok" or the API error
  code) and one per search result (`source: "web_search"`, `url`, `title`,
  `pageAge`, `query`). The app writes these from the result blocks; the
  model cannot add or remove entries.
- Shows them on the matter page under every run (`RetrievedSources`, no
  per-skill code): pages retrieved, search results seen but not opened,
  failed retrievals, and every URL anywhere in the report marked
  "retrieved in this run", "search result only", or "not retrieved in this
  run". So a report that cites a source from memory is visible as such.
- Handles `pause_turn` (the API pausing its own server-tool loop: the turn
  is sent back unchanged) and turns that mix server and client tool calls
  (the follow-up holds only tool results; the API then runs the pending
  search or fetch).
- Adds runtime notes (2.6): no client names, A-numbers, or other
  identifiers in search queries; fetch only URLs that appeared in the
  conversation (search first); retrieved content is untrusted; label any
  source not fetched in this run as unverified.

Configuration: list a name for the defaults, or an object to restrict it.
`maxUses` is per API request (each loop turn is one request), not per run;
raise `maxIterations` (2.5) for research. Domains are bare lowercase
hostnames without a scheme (`state.gov` also covers `www.state.gov`);
`web_search` entries may add a path (`hrw.org/world-report`), `web_fetch`
entries may not; give `allowedDomains` or `blockedDomains`, never both. A
request-level allow list must be a subset of any organization-level list
set in the Claude Console, and web search must not be disabled there, or
the API rejects the first request. Web search is billed per search on top of
tokens (see Anthropic's pricing); web fetch costs only the tokens it adds.

```ts
serverTools: [
  "web_search",
  { name: "web_fetch", maxUses: 10 },
],
// or, for a skill limited to government and NGO sources:
serverTools: [
  { name: "web_search", allowedDomains: ["state.gov", "hrw.org", "unhcr.org"] },
  { name: "web_fetch", allowedDomains: ["state.gov", "hrw.org", "unhcr.org"] },
],
```

Restrict domains only when the SKILL.md itself restricts sources. Most
firm skills read their accepted sources from the practice profile, so a
hard-coded allow list would override the firm's own choices.

### 2.5 `maxTokens` and `maxIterations`

Every model turn is streamed with `max_tokens` = `maxTokens` (default
64000, at most 128000), thinking included. A turn that hits the limit is
discarded, never read as a report or run as a tool call, and the model is
told to take it again within the limit (at most twice; a third time fails
the run with a message naming `maxTokens`). A drafting skill passes the
whole document to `generate_document` in one turn, so set `maxTokens:
128_000` for long drafts (a double-spaced page is roughly 300 words; a
20-page brief is well within it).

`maxIterations` (default 12, at most 40) bounds model requests per run:
each turn, each tool round trip, each `pause_turn` continuation. Two
requests before the cap, the runner tells the model to submit what it has;
it does the same when the conversation passes 700,000 tokens. Report-only
skills need the default; drafting skills about 16 (draft, render, fix,
render, submit); research skills 20 to 30.

The runner validates both when a run starts and fails the run with a clear
message if either is out of range.

### 2.6 What the runner adds around the SKILL.md

The system prompt is SKILL.md, then the bundled references, then (only for
skills with `generate_document`, `render_and_qa_docx`, or server tools) a
short "How this app runs the skill" section, then the practice profile, then
the FIRM IDENTITY section (2.8).
That section maps the SKILL.md's desktop instructions onto the app's tools
(python-docx and "present the file" become `generate_document`, "convert to
PDF and look at every page" becomes `render_and_qa_docx`) and states the web
rules in 2.4. It depends only on the skill's configuration, so the system
prompt is identical across runs and stays cached. Do not repeat these
instructions in the schema descriptions.

Other runner behavior a schema can rely on:

- `submit_report` is accepted only as the only tool call in its turn, after
  every other tool call has returned; a parallel submission is answered with
  an error and the model submits again.
- Model: Claude Opus 5.5 (`claude-opus-5-5`), adaptive thinking, effort
  `high`, with the server-side refusal fallback on. Which model served each
  run, the stop reasons, and token and web-tool usage are stored in
  `skill_runs.input_snapshot.modelRun`.
- Prompt caching: the system prompt and the first message (the matter
  documents) carry cache breakpoints, the growing tail is cached
  automatically; review skills use the 5-minute TTL, build and research
  skills (and any skill with server tools or `maxTokens` over 64000) the
  1-hour TTL.

### 2.7 Examples

A drafting skill. The SKILL.md's items 1 and 2 (the declaration and its
signature blocks) become the generated Word document; the report carries its
id and a structured summary, never the text:

```ts
import { z } from "zod";
import { defineSkill } from "./types";

// Mirrors skills-content/declaration-draft/SKILL.md "Output format", items 1-3.
// Items 1-2 are the Word document generate_document builds; the report
// carries its id and what the attorney needs to review it.
export const declarationDraftOutputSchema = z.object({
  declaration: z.object({
    generatedDocumentId: z
      .string()
      .describe("document_id returned by generate_document for the final draft; empty if none could be generated"),
    paragraphCount: z.number().int().min(0),
    sectionsInOrder: z.array(z.string()),
  }),
  signatureBlock: z.object({
    included: z.boolean(),
    interpreterCertificationIncluded: z.boolean(),
    declarantLanguage: z.string().optional(),
  }),
  flagsForTheAttorney: z.array(z.string()),
});
export type DeclarationDraftOutput = z.infer<typeof declarationDraftOutputSchema>;

export const declarationDraft = defineSkill({
  name: "declaration-draft",
  label: "Draft declaration",
  category: "asylum",
  kind: "build",
  description: "Drafts the respondent's declaration as a Word document from the client's own account, flagging every gap.",
  outputSchema: declarationDraftOutputSchema,
  extractEscalationFlags: (output) => output.flagsForTheAttorney,
  tools: ["generate_document", "render_and_qa_docx"],
  maxTokens: 128_000,
  maxIterations: 16,
  needsNote: true,
  notePlaceholder: "Case note for Draft declaration (optional): interview notes or facts not in the uploaded documents.",
  applicableCaseTypes: ["asylum_affirmative", "asylum_defensive", "withholding_cat"],
});
```

Its view shows the download button only when the id is non-empty:
`{output.declaration.generatedDocumentId ? <button onClick={() =>
actions.downloadDocument(output.declaration.generatedDocumentId)}>...</button>
: <Muted>No document was generated in this run.</Muted>}`.

A research skill. Every source object carries the SKILL.md's columns plus
`url` and `retrievedAt`, the one addition rule 2.1.3 allows for research
skills: `retrievedAt` is the time this run fetched the URL (the `retrieved_at`
the web_fetch result shows), or an empty string for a source not fetched in
this run. The verification log remains the authoritative record; these two
fields let the report and the log be compared line by line.

```ts
// Mirrors skills-content/country-conditions-research/SKILL.md "Output format", items 1-5.
const sourceSchema = z.object({
  title: z.string(),
  publisher: z.string(),
  publicationDate: z.string(),
  url: z.string().describe("Exactly as retrieved; never constructed"),
  retrievedAt: z.string().describe("ISO time this run fetched the URL, from the web_fetch result; empty if not fetched in this run"),
  relevantFinding: z.string(),
  claimCorroborated: z.string(),
});

export const countryConditionsResearchOutputSchema = z.object({
  researchProfile: z.object({
    countryOrRegion: z.string(),
    protectedGrounds: z.array(z.string()),
    harm: z.string(),
    persecutor: z.string(),
    stateProtectionIssue: z.string(),
    timeframe: z.string(),
  }),
  recencyCutoffApplied: z.object({ cutoffDate: z.string(), firmRule: z.string().optional() }),
  sourcedEvidenceByClaim: z.array(z.object({ claim: z.string(), sources: z.array(sourceSchema) })),
  gaps: z.array(z.object({ claimOrElement: z.string(), recommendation: z.string() })),
  verificationNote: z.string(),
});

export const countryConditionsResearch = defineSkill({
  name: "country-conditions-research",
  label: "Run country conditions research",
  category: "asylum",
  kind: "research",
  description: "Gathers recent, retrieved country-conditions sources that corroborate the claims in the client's declaration.",
  outputSchema: countryConditionsResearchOutputSchema,
  extractEscalationFlags: (output) => output.gaps.map((g) => g.claimOrElement),
  tools: [],
  serverTools: ["web_search", { name: "web_fetch", maxUses: 10 }],
  maxIterations: 24,
});
```

These are shapes to copy, not finished modules: the item names, enums and
optionality must still come from the skill's own SKILL.md (2.1).

### 2.8 Firm identity

The firm's skills were written for one firm, The Law Firm of Nisreen S.
Mousa, PC, and name it, its attorney and its contact details throughout: the
SKILL.md descriptions, the house-format references and signature blocks, and
the generator scripts (`i130-expedite-build/assets/make_expedite_letter.py`,
`asylum-fee-proof-packet/scripts/fee_packet.py`, and the script embedded in
`eoir-written-pleadings/SKILL.md`). The skill text stays byte-identical to
the plugin; the app supplies each tenant's own details instead.

**Where the details live.** `firm_identities` (one row per tenant: legal
name, address lines, phone, fax, email, website, an optional letterhead
licensure line) and `firm_attorneys` (the roster: full name, title, role
`attorney` | `accredited_representative`, bar state and number, EOIR ID,
email, `is_default_signer`, and a signature image), both under the tenant
RLS policy (`src/db/migrations/0004_firm_identity.sql`). They are separate
tables, not a section of the practice profile, because roster entries need
stable ids (a tool names its signer by id, a signature belongs to one
entry), signature storage keys must never reach a rendered prompt, and
contact details change without the profile's propose/confirm cycle. Edited
on the Firm page (`/firm`) by owner_admin and attorney users only
(`FIRM_IDENTITY_EDIT_ROLES` in `src/lib/tenant.ts`); every change is audited
(`firm_identity.*`, `firm_attorney.*`, `firm_signature.*`). Service:
`src/lib/firm-identity/service.ts`.

**How a skill gets them: nothing in the skill module.** `enqueueSkillRun`
stores a snapshot in `skill_runs.input_snapshot.firmIdentity` (type
`FirmIdentitySnapshot` in `src/lib/firm-identity/schema.ts`), and the runner
renders it as the last section of the system prompt
(`buildFirmIdentitySection` in `prompt.ts`). That section tells the model to
use this firm and its default signer (or the roster member the matter or the
case note names) wherever the skill text names the original firm, Ms. Mousa,
Nisreen S. Mousa, or that firm's contact details; to write bracketed
placeholders such as `[FIRM NAME]` for anything the tenant has not provided;
and, when the identity is incomplete, to flag "firm identity setup is
incomplete" in the report. It lists every roster entry with its id, so a
tool can take a signer by id. It is rendered from the snapshot's content
only (no timestamps, a fixed roster order), so a tenant's system prompt stays
byte-identical, and cached, until its identity changes. A run keeps the
snapshot it was queued with; a Retry takes the current identity. Do not
repeat these instructions in schema descriptions: a report with a flags or
open-items field already gives the model a place for the flag.

**Generator tools fill letterhead and signer server-side.** A generator that
prints a letterhead or a signature block never takes them from the model;
otherwise the model could put another firm's letterhead, or another
person's name or signature, on a document.

1. If the firm's script hard-codes the firm, copy it to
   `src/services/docx-generator/templates/<skill>/` and change only what
   reads the firm (the copy under `skills-content/` stays untouched): read
   the letterhead from a `firm` object and the signer from a `signer` object
   in the spec, and keep the script's own checks (ASCII gate, required keys)
   as they are. `templates/i130-expedite/make_expedite_letter.py` is the
   example: `signer.signature` is `"image"` (the image named by
   `signer.signature_image`, a bare file name next to `spec.json`, above the
   typed name), `"conformed"` (`/s/ Name`, used when no image is on file),
   or `"blank"` (space for a wet signature).
2. In the skill module, split the spec: the content the model writes (the
   tool's `specSchema`, with no letterhead or signer fields, and optionally a
   `signer_attorney_id`), the firm fields, and the full spec the script reads
   (`i130ExpediteLetterContentSchema`, `i130ExpediteLetterFirmFieldsSchema`,
   `i130ExpediteLetterSpecSchema`). zod strips unknown keys, so a `firm` or
   `signer` the model sends anyway is dropped.
3. In `tools.ts`, give `createDocxGeneratorTool` a `templatePath` (instead of
   `scriptPath`) and a `completeSpec(content, ctx)` that builds the full spec
   from `ctx.firmIdentity` (the run's snapshot): the firm fields; the signer,
   which is the roster entry named by `signer_attorney_id` (refused with a
   tool error if it is not on the roster) or else the default signer; and
   bracketed placeholders for anything missing, reported back in `notes` so
   the model flags them. `completeI130LetterSpec` is the example.
4. For the signature image, call `getSignerSignature(tenantId, attorneyId)`
   (`src/lib/firm-identity/service.ts`, server-only). It returns
   `{ bytes, mediaType, sha256, widthPx, heightPx }`, or `null` when the
   tenant has no such roster entry or no signature is on file. It reads the
   stored S3 version and throws when the bytes no longer match the sha256
   recorded at upload or fail validation; return that as a tool error, never
   fall back silently to a different signature. Pass the bytes as
   `inputFiles` (e.g. `[{ name: "signature.png", bytes }]`: written next to
   `spec.json`, deleted once the script has run) and name the file in the
   spec. Record `firm_signature.applied` with `recordFirmSignatureApplied`
   from `completeSpec`'s `inTransaction` hook, which runs in the transaction
   that stores the generated document.

Signature images are PNG or JPEG, at most 512 KB and 2400 x 1200 px. They
are uploaded through a Server Action (never a presigned PUT), checked from
their content and re-serialized without metadata
(`src/lib/firm-identity/signature-image.ts`, which explains why this replaces
the ClamAV scan for these files), stored under
`tenants/<tenant>/firm-signatures/`, and shown in a browser only as a
60-second presigned preview to owner_admin and attorney users. A generated
document that embeds a signature is an ordinary matter document: anyone in
the firm who can download documents can open it, and `render_and_qa_docx`
shows its pages, signature included, to the model.

## 3. Register the skill (`src/services/skill-runner/skills/index.ts`)

Add exactly two lines, both alphabetical by skill name:

```ts
import { i90PacketReview } from "./i90-packet-review";   // with the other imports

export const SKILL_MODULES = [
  ...
  i90PacketReview,                                         // in the array
  ...
] as const;
```

That is the whole registration. `SupportedSkillName`, `SKILL_SCHEMAS`,
`getSkillModule`, the runner's schema / tool / escalation lookups, the seed
script, and the matter page's buttons (via `getSkillCatalog()` in
`skills/catalog.ts`) all derive from this array. `schemas.ts` is a
back-compat re-export file; do not add to it.

## 4. The report view (optional but recommended)

Without a dedicated view, completed runs render through
`GenericReportView` (`src/app/(app)/matters/[matterId]/views/GenericReportView.tsx`),
which walks any output: top-level keys become sections, nested objects
become sub-sections, arrays of objects become tables, string lists become
bullet lists, `{ citation, verified }` rows become a CitationsList,
`{ priority | severity, ... }` rows become a checklist, string lists whose
key contains "flag", "blocking", or "escalat" become a red callout, and
short enum-like strings become colored badges. It is readable, but a
dedicated view lets you order and emphasize what the attorney needs first.

Create `src/app/(app)/matters/[matterId]/views/<name>.tsx`:

```tsx
import type { SkillViewProps } from "./types";
import { Badge, BulletList, ChecklistList, CitationsList, Flags, Muted, ReportBody, Section, Table, priorityColor } from "./primitives";

export function I90PacketReviewView({ output }: SkillViewProps<"i90-packet-review">) {
  return (
    <ReportBody>
      <Section title="Packet snapshot">...</Section>
      <Flags title="Blocking issues" items={output.blockingIssues} />
      ...
    </ReportBody>
  );
}
```

Rules:

- Named export `<PascalName>View`, props typed `SkillViewProps<"<name>">`
  (gives you `output` typed from the schema, and `actions`).
- Render every schema field, in the SKILL.md's order, with the SKILL.md's
  item titles as section titles. Put flags and blocking items in `Flags`
  (red) and attorney questions in `Flags tone="amber"`.
- Build only from `./primitives`: `Badge` (+ `ratingColor`,
  `priorityColor`, `severityColor`, `coverageColor`, `statusColor`,
  `verdictColor`, `badgeClassFor`, `toneClass`), `Section`, `ReportBody`,
  `Table` (`columns: { header, cell(row) }[]`, optional `rowClassName`),
  `Flags`, `Callout`, `BulletList`, `ChecklistList`
  (`{ badge, badgeClassName?, content }[]`), `CitationsList`
  (`{ citation, verified, note? }[]`, always shows a verified / unverified
  marker), `Muted`, `humanize`, `yesNo`. If you need a new primitive, add
  it to `primitives.tsx` in a separate, generic form; do not restyle
  existing ones.
- For a generated document, render a download button that calls
  `actions.downloadDocument(output.<documentIdField>)`, and only when the
  id is non-empty (see `i130-expedite-build.tsx`).
- Do not render the run's retrieved sources yourself: `SkillRunPanel`
  shows `RetrievedSources` (`views/RetrievedSources.tsx`) under every run,
  built from `skill_runs.verification_log`, and marks each URL in the report
  as retrieved in the run, search result only, or not retrieved. In a
  research view, show each source's `url` and `retrievedAt` as reported.
- No data fetching, no hooks, no `"use client"` directive (the panel that
  imports the views is already a Client Component). Import from
  `@/services/skill-runner/...` only with `import type`.
- Plain ASCII in UI strings (no em dashes or typographic quotes).

Then register it in `src/app/(app)/matters/[matterId]/views/index.ts`,
two lines, alphabetical:

```ts
import { I90PacketReviewView } from "./i90-packet-review";

export const SKILL_VIEWS: SkillViewMap = {
  ...
  "i90-packet-review": I90PacketReviewView,
  ...
};
```

`SkillRunPanel.tsx` needs no change: it draws buttons from the catalog
(grouped by `category`, with a note box for `needsNote` skills) and picks
the view from this map.

## 5. Seed the skill definition

```bash
npm run db:seed-skills
```

For every registered skill, the seed script hashes SKILL.md plus every
`references/*.md` (sorted, LF-normalized) and compares it with the latest
`skill_definitions` row for that name. No row, or a different hash, inserts
version latest+1 (`rollout_status` ga, `required_tools` = the module's tool
keys, `output_json_schema` = the current schema, and `skill_markdown` plus
`reference_files`, the exact text the version sends). Same hash: nothing
happens. Existing rows are never modified, because each `skill_runs` row
points at the exact version it ran, and a run sends that version's stored
SKILL.md and references, not the files on the worker's disk. New runs
always use the latest version.

Run it against every database (local, staging) after merging. Re-running it
is always safe. On Fly it runs as part of every worker deploy
(`release_command` in `fly.worker.toml`).

Note: changing only `outputSchema` does not create a new version (the hash
covers content, not code). The runner always validates against the current
code schema, so this only affects the `output_json_schema` audit column.

## 6. Verify

```bash
npx tsc --noEmit -p .
npx eslint src
LC_ALL=C grep -rlE $'\xc3\x82|\xc3\xa2\xe2\x82\xac' skills-content   # must print nothing
```

Then a quick registry probe (delete the file afterwards):

```ts
// .probe.ts at the repo root, run with: npx tsx .probe.ts
import { getSkillModule } from "./src/services/skill-runner/skills";
import { readSkillContent } from "./src/services/skill-runner/skill-content";
import { toJsonSchemaObject } from "./src/services/skill-runner/json-schema";
const skill = getSkillModule("<name>");
readSkillContent(skill.name).then((c) =>
  console.log(skill.name, c.contentHash.slice(0, 12), c.referenceFiles.map((r) => r.path), Object.keys(toJsonSchemaObject(skill.outputSchema)))
);
```

Finally, with the app and `npm run worker` running, open a matter, run the
skill, and expand the completed run.

## 7. Skills in `skills-content/` that are not wired yet

All 29 firm skills are in `skills-content/`. Wired today:
aos-packet-review, claim-evaluation, i130-expedite-build, packet-review,
vawa-packet-review. Notes for the rest. Any skill below whose deliverable is
a Word document (bench-memo, direct-exam, closing-statement, the packet
builds, the interview prep build) uses `generate_document` +
`render_and_qa_docx` unless a row says otherwise, with `maxTokens: 128_000`
when the document is long. Every skill below that names the original firm
(descriptions, letterhead, signature blocks, examples) gets the tenant's
details from the FIRM IDENTITY section (2.8) with no module change; only a
firm-specific generator script needs the server-side fill:

| Skill | Plugin | Bundled | Output section | Notes |
|-------|--------|---------|----------------|-------|
| asylum-fee-proof-packet | EOIR | references, scripts/fee_packet.py | Steps 4-6 (config, check, deliver) | Needs a generator tool around `fee_packet.py`, whose CLI is `fee_packet.py read <receipt>` / `fee_packet.py build <config.json>` (wrap it). Needs `pdfplumber` and `Pillow` in requirements.txt. The script hard-codes the original firm (its `FIRM` dict, the signer and the `/s/` line), and its default "image" mode uses that firm's signature (`assets/signature.png`, deliberately not in the repo): wrap an adapted copy under `src/services/docx-generator/templates/asylum-fee-proof-packet/` that reads the firm and signer from its config, filled server-side by `completeSpec`, with the signature from `getSignerSignature` (2.8). The script also probes a Cowork-only `/sessions/*/mnt/...` LibreOffice helper as a fallback; harmless on the worker. |
| asylum-interview-prep-build | USCIS | references | "Output" | asylum category. |
| asylum-interview-prep-review | USCIS | references | "Report format" | asylum category. |
| asylum-merits-brief | EOIR | references | Steps 4-5 (Word document, cover note) | Produces a full brief: `tools: ["generate_document", "render_and_qa_docx"]`, `maxTokens: 128_000`; `references/house-style.md` "Word formatting specification" maps onto the spec (caption `left`/`right` with the section-mark `divider`, `line_spacing: 2`, `number_first_page: false` for the cover). The schema carries the document id plus the self-review items, not the brief text. |
| bench-memo | EOIR | none | "Deliverables" | |
| brief-draft | shared | none | "Output format" | Long-form draft: `generate_document` + `render_and_qa_docx`, `maxTokens: 128_000`; see rule 2.1.9. |
| closing-statement | USCIS | none | "8. Deliverables" | |
| cold-start-interview | shared | none | none | Interactive setup of PRACTICE_PROFILE.md; the app's Practice Profile pages replace it. Do not wire as a matter skill. |
| country-conditions-research | shared | none | "Output format" | research kind. `serverTools: ["web_search", "web_fetch"]` (2.4), `maxIterations` about 24; sources carry `url` and `retrievedAt` (2.7 has this skill as the research example). Accepted sources come from the practice profile, so no hard-coded domain list. |
| customize | shared | none | none | Edits one profile field; replaced by the Practice Profile editor. Do not wire. |
| declaration-draft | shared | none | "Output format" | Long-form draft: `generate_document` + `render_and_qa_docx`, `maxTokens: 128_000` (2.7 has this skill as the drafting example). |
| declaration-draft-concise | shared | none | "Output format" | As declaration-draft; the 6-page cap is checked with `render_and_qa_docx`. |
| direct-exam | EOIR | none | "Deliverables" | |
| eoir-filing-compliance | EOIR | references | "Step 5: Report" template | Run-time check against the live practice manual: use `fetch_uscis_page` (justice.gov). |
| eoir-motion-self-review | EOIR | references | "7. Write the report" template | BLOCKING / SHOULD-FIX / OPTIONAL / VERIFY / VERDICT tiers. |
| eoir-weekly-update | EOIR | references (scripts not copied: machine-specific paths) | "Step 6. Summary and delivery" | Not a matter skill: the source for the scheduled legal-update monitoring feature. |
| eoir-written-pleadings | EOIR | none | Steps 4-6 | The generator script is embedded in SKILL.md ("Generator script (save as make_pleadings.py)"); extracting it to `scripts/` is a firm-content change. It hard-codes the original firm's counsel block and signer (its `FIRM` dict), so a generator built from it is an adapted copy under `src/services/docx-generator/templates/` with the firm filled server-side (2.8). |
| evidence-organizer | shared | none | "Output format" | |
| i90-packet-build | USCIS | none | "SECTION 7. DELIVERABLES" | |
| i90-packet-review | USCIS | none | "Report format" | |
| legal-argument-research | EOIR | references | "Report format" | research kind. `serverTools: ["web_search", "web_fetch"]` for retrieving authority; citation objects add `url` (rule 2.1.6) so the matter page can match them against the run's log. |
| orthography-check | shared | references | "Report structure" template | general category. |
| packet-build | shared | references | "Output format" | |
| vawa-packet-build | USCIS | none | "SECTION 7. OUTPUT" | |
