# Immigration Practice Platform

Multi-tenant SaaS for immigration case review and packet building, built on top of
the firm's Claude Skills (see `skills-content/`). See `.claude/plans/` (in the
session that built this) for the original architecture plan — this README is
the practical "how do I actually run this" companion.

I (Claude) can write and test the code, but I can't create accounts, agree to
terms, or enter payment details on your behalf — those steps below are yours.

## 1. Create the external accounts

You'll need four things before this app can run for real. Free/starter tiers
are enough to develop against; costs only show up as you get real usage.

### Neon (Postgres database)

1. Create an account at neon.tech and a new project.
2. Copy the **pooled** connection string (Dashboard → Connection Details →
   "Pooled connection").
3. Paste it into `.env.local` as `DATABASE_URL`.

### Clerk (authentication + multi-tenant organizations)

1. Create an app at dashboard.clerk.com.
2. Enable **Organizations** (Configure → Organizations).
3. Add custom roles under Organizations → Roles — create exactly these four,
   matching what `src/app/api/webhooks/clerk/route.ts` expects:
   - `org:owner_admin`
   - `org:attorney`
   - `org:paralegal`
   - `org:read_only`

   What each role may do is enforced in every Server Action
   (`requireRole` in `src/lib/tenant.ts`): owner/admin, attorney and
   paralegal may create matters, clients and parties, upload and rescan
   documents, run and retry skills, and draft the practice profile; only
   owner/admin and attorney may confirm a practice profile version (it
   becomes part of every later skill run's prompt) and edit the firm
   identity on the Firm page (letterhead, attorney roster, signature images). `read_only` may open
   pages and download clean documents, nothing else. Any other Clerk role,
   including Clerk's default `org:member`, is stored as `read_only`, so give
   new members one of the four roles above.
4. Copy the publishable key and secret key into `.env.local` as
   `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`.
5. Once you have a public URL for the app (even a temporary tunnel while
   developing), add a webhook endpoint at `<your-domain>/api/webhooks/clerk`,
   subscribed to `organization.*` and `organizationMembership.*` events. Copy
   the signing secret into `.env.local` as `CLERK_WEBHOOK_SECRET`. Without
   this webhook, signing up and creating an organization in Clerk will not
   create a matching `Tenant`/`Membership` row in the database, and the app
   will tell you so on first load.

### AWS (S3 document storage)

1. Create an S3 bucket (private, block all public access, **versioning
   on**). Versioning is required: the malware scan records the object
   version it read, and downloads and skill runs read only that version, so
   a file put again through a still-valid upload URL after its scan is
   never served. Without versioning every upload ends "Not scanned".
2. Create an IAM user (or role) with `s3:PutObject`, `s3:GetObject` and
   `s3:GetObjectVersion` scoped to that bucket, and its access key pair.
3. Fill in `.env.local`: `AWS_REGION`, `AWS_ACCESS_KEY_ID`,
   `AWS_SECRET_ACCESS_KEY`, `S3_DOCUMENTS_BUCKET`.

### Anthropic (the Skill Runner)

1. Create a key at console.anthropic.com — use the **Claude API**, not a
   claude.ai consumer login.
2. **Before any real client PII flows through**, apply for **Zero Data
   Retention** given how sensitive this data is (asylum narratives, medical
   and criminal history, A-numbers). Talk to Anthropic sales/support about
   this — it's an account-level setting, not something in this codebase.
   The research skills' web tools are already configured in the
   ZDR-eligible way (see "Web research and the verification log" below).
3. Put the key in `.env.local` as `ANTHROPIC_API_KEY`.
4. In the Claude Console, leave **web search** enabled for the
   organization (Settings, Capabilities): research skills use the API's web
   search and web fetch tools, and a request that includes them fails if an
   administrator has disabled web search. An organization-level domain
   allow list there also limits what any skill can search or fetch.

Copy `.env.example` to `.env.local` and fill in all of the above.

## 2. First-time local setup

```bash
npm install
npm run db:migrate       # creates tables + row-level security policies
npm run db:seed-skills   # inserts a new skill_definitions version for each registered
                         # skill whose SKILL.md or references changed; safe to re-run
npm run dev
```

Each skill version stores its SKILL.md and its `references/*.md`
(`skill_definitions.skill_markdown` and `reference_files`), and a run sends
exactly the stored copy of the version it is pinned to, whatever the files
on disk say. A version seeded before `reference_files` existed has no copy:
its runs read the files from disk and fail with a message to re-run the
seed if they no longer match that version's `content_hash`. What a version
does not store is code: generator scripts and their assets, output schemas
and tools come from the worker image that ran the run, recorded as
`skill_runs.input_snapshot.workerImage` (Fly's `FLY_IMAGE_REF`; null when
the worker runs outside Fly).

In a **second terminal**, start the skill-run worker:

```bash
npm run worker
```

Skill runs and upload processing (malware scan + text extraction) execute in
this worker process, not in the Next.js request. `npm run dev` alone will
only ever leave runs sitting in `queued` and uploads sitting at "Scan
pending". See "Skill runs now go through a background queue" and "Uploads:
malware scan and text extraction" below.

Then:

1. Open http://localhost:3000, sign up, and create your firm's organization
   in Clerk when prompted.
2. The Clerk webhook (see above) needs to actually reach your machine for
   the tenant to get created — while developing locally without a public
   URL, use a tunnel (e.g. `ngrok http 3000`) and point the Clerk webhook at
   the tunnel's URL instead of localhost.
3. Go to **Practice Profile** and run through the setup — every skill run
   reads this profile first, so nothing meaningful will work until it's
   filled in.
4. Go to **Firm** and enter the firm's letterhead details and its attorneys
   and accredited representatives (mark the default signer, and upload
   signature images if documents should carry them). Skill runs use these
   in place of the firm the skills were written for; until they are set,
   runs write placeholders such as [FIRM NAME] and flag the gap (see
   "Firm identity" below).
5. Create a matter, add a client as a party, upload its documents, and run
   a skill from the matter page (the buttons are grouped by category, and
   those suited to the matter's case type come first). Most skills offer an
   optional case note for what the uploaded documents will not show (for
   **I-130 expedite build**, the I-797C receipt details and the urgency, in
   your own words); its placeholder says what to include.

### Type checking and lint

```bash
npm run typecheck   # next typegen && tsc --noEmit
npm run lint
```

Use `npm run typecheck`, not a bare `tsc --noEmit`. The global route type
helpers (`LayoutProps`, `PageProps`, `RouteContext`) are generated by Next
into `.next/types/`, which is gitignored along with `next-env.d.ts`, so on a
fresh clone (or after deleting `.next`) a bare `tsc` fails with "Cannot find
name 'LayoutProps'" in `src/app/layout.tsx`. `next typegen` writes them
without a full build; `next dev` and `next build` also write them.

### Skill runs now go through a background queue

Triggering a skill run inserts a `queued` row and returns immediately; the
`npm run worker` process (`src/worker.ts`, using `pg-boss` against
`QUEUE_DATABASE_URL`) picks it up, runs the same agentic loop that used to
run inline, and updates the row to `running` then `completed`/`failed`. The
matter page polls for status while any run is `queued`/`running`, so no
manual refresh is needed. A run that fails is not automatically retried
(these loops can have side effects like a live fetch or a generated
document, so blind retry isn't safe). A failed run has a **Retry** button
instead; see "Stuck runs, Retry, and worker shutdown" below.

The worker runs `src/worker.ts` with the `react-server` export condition:
the skill runner's modules import `server-only`, which throws under plain
Node unless that condition is set. `npm run worker` uses `tsx watch
--conditions=react-server` (restarts on file changes); `Dockerfile.worker`
uses `node --conditions=react-server --import tsx`, so Node itself is the
process that receives the stop signal. Queues are created on first
connection (`src/services/queue/boss.ts`).

### Stuck runs, Retry, and worker shutdown

- **Retry.** Every failed run has a Retry button. It queues a new run (a
  new row; the failed one stays in the list, and the new one is marked
  "(retry)") of the same skill with the same case note, on the matter's
  current documents and practice profile and the skill's latest version.
  The link is stored as `input_snapshot.retryOfRunId`. Only a failed run
  can be retried, and only once at a time: a second Retry while the first
  is still queued or running is refused.
- **Stuck-run sweep.** The worker schedules a pg-boss job,
  `skill-run-stuck-sweep`, every 5 minutes
  (`src/services/skill-runner/stuck-runs.ts`). It marks a run failed, with
  a message saying what happened and to use Retry, when:
  - it is `running` but its pg-boss job has ended or no longer exists. Each
    skill-run job carries a 5-minute heartbeat that the worker refreshes
    every minute while the run works, so a crashed or killed worker's job is
    failed by pg-boss within minutes, and the sweep then fails the run
    (typically 5 to 15 minutes after the crash);
  - it has been `running` for more than 4.5 hours (the job's 4-hour expiry
    plus a margin), whatever its job says;
  - it has been `queued` for more than 10 minutes with no pg-boss job that
    would ever start it (the send failed, or the job ended or was deleted).
  Finding these runs is the one cross-tenant query in the worker: it runs
  in service context (`withServiceContext`) and reads only run ids, tenant
  ids, statuses and ages. Each change is made in that run's own tenant
  context and only if the run is still in the status the sweep saw, so a
  run that finished meanwhile is never overwritten.
- **Enqueue failures.** If the job cannot be put on the queue after the run
  row is created, the run is marked failed at once (instead of sitting
  `queued`) and the error is shown.
- **Graceful shutdown.** On SIGTERM or SIGINT (Fly sends `kill_signal`
  when it stops the machine for a deploy or restart) the worker stops
  taking jobs, waits up to 90 seconds (`WORKER_SHUTDOWN_GRACE_SECONDS`,
  optional, 1 to 280) for jobs in progress, then stops pg-boss cleanly:
  upload scans still running go back on the queue (they have retries), and
  skill runs still running are marked failed with "interrupted by a worker
  shutdown, use Retry". A second signal stops waiting. `fly.worker.toml`
  sets `kill_signal = "SIGTERM"` and `kill_timeout = 120` (Fly's defaults
  are SIGINT and 5 seconds). Locally, `tsx watch` kills the worker 5
  seconds after a restart or Ctrl+C, so a run in progress then is failed by
  the sweep a few minutes later instead.
- **Runs only move forward:** queued, then running, then completed or
  failed. Once a run is failed (by the sweep or a shutdown), a worker that
  was somehow still working on it cannot flip it to completed; it logs that
  the report was discarded.

### Audit log

`audit_logs` (append-only: a trigger refuses UPDATE and DELETE) gets one row
per event below, written by the service layer in the same transaction as
the change it records, through `recordAuditEvent` in
`src/lib/audit/service.ts` (which also lists every action string):

| Action | When | Actor |
| --- | --- | --- |
| `document.upload_initiated` | an upload's document row is created and its presigned PUT URL issued | the uploading user |
| `document.download` | a presigned download URL is issued | the user |
| `document.download_blocked` | a download is refused because the file has not scanned clean (`after.reason`: `malware_scan_infected`, `malware_scan_pending` or `malware_scan_error`) | the user |
| `skill_run.requested` | a run is queued, including a Retry (`after.retryOfRunId`) | the requesting user |
| `skill_run.completed` | the worker records a run's report | `system:skill-run-worker` |
| `skill_run.failed` | a run is marked failed (`after.reason`: `run_error`, `enqueue_failed`, `stuck_running`, `worker_stopped`, `never_started`, `worker_shutdown`) | `system:skill-run-worker`, `system:skill-run-queue`, `system:stuck-run-sweeper` or `system:worker-shutdown` |
| `practice_profile.confirm` | a practice profile version is confirmed and becomes active (value kept from before this list) | the confirming user |
| `firm_identity.update` | the firm's letterhead details are created or changed (`after.changedFields` names the fields) | the user |
| `firm_attorney.create` / `.update` / `.delete` | a roster entry is added, changed (including becoming or ceasing to be the default signer) or removed | the user |
| `firm_signature.upload` / `.remove` | a signature image is stored (with its sha256, type, size and dimensions) or removed | the user |
| `firm_signature.preview` | a 60-second preview URL for a signature image is issued | the user |
| `firm_signature.applied` | a generator embeds a signature image in a generated document (`after.documentId`, `after.skillRunId`) | `system:skill-run-worker` |

Every row has the tenant, the actor (a Clerk user id, or a `system:` id for
what the app does itself, with the user the run was for in
`after.requestedBy`), the action, and the target (`resource_type` and
`resource_id`). Because the log can never be edited, entries hold ids,
statuses, counts and reason codes only: no file names, case notes, report
text or raw error text (the run's error stays on its `skill_runs` row).
`ip_address` is not filled in yet.

### Uploads: malware scan and text extraction

Uploading a document is two steps: the browser PUTs the file straight to S3,
then calls a server action that puts a `document-ingest` job on the queue.
The worker's job (`src/services/ingest/ingest.ts`) then:

1. Downloads the file (up to 150 MB; anything bigger is marked "error", not
   scanned) and notes the S3 object version it read. A bucket without
   versioning gives no version to pin, so the file is marked "error"
   without scanning.
2. Scans it with ClamAV (`clamscan`, with `--alert-exceeds-max` so a file too
   big to scan fully is reported, not passed). The result goes in
   `documents.malware_scan_status`: `clean`, `infected` (with the signature in
   `ingestion_note`), or `error` when the scan couldn't run. A missing
   scanner or signature database is always `error`, never `clean`. A clean
   result is stored together with the version scanned
   (`documents.s3_version_id`).
3. Only for a clean file, extracts its text into `documents.extracted_text`:
   `pdftotext -layout` for PDFs (with `[Page N]` markers, and the page count
   from `pdfinfo`), `src/services/ingest/docx_to_text.py` (python-docx) for
   `.docx`, a plain decode for text files. Capped at 500,000 characters.
   Images and scanned PDFs have no text layer and no OCR is run; skill runs
   read those directly instead (below).

Each status change is conditional on the status the job started from, so a
second job for the same document (two worker machines, a retry) can never
overwrite another's result: an `infected` never turns `clean`.

**The gate fails closed.** Only a document whose scan came back `clean` can
be downloaded or given to a skill run, and both read the scanned version
only (`s3_version_id`), never whatever has been put to the key since (the
upload URL stays valid for 5 minutes). `infected`, `pending` (not scanned
yet) and `error` (could not be scanned) documents are refused by
`getDocumentDownloadUrl` (audited as `document.download_blocked`) and listed
to the model as excluded or not reviewed. Documents the app generates itself
(the expedite letter, drafts) are stored as `clean`, pinned to the version
written, and queued for text extraction only.

**Sandbox.** Every tool that reads uploaded or generated bytes (`clamscan`,
`pdfinfo`, `pdftotext`, python-docx, LibreOffice, `pdftoppm`, the Python
document generators) runs through `src/services/sandbox/untrusted-exec.ts`:
with an environment holding no secrets (no database URLs, API keys or AWS
keys), and on the worker image as an unprivileged user (`doctools`, via
`setpriv`) with no network (`unshare --net`). `Dockerfile.worker` sets
`UNTRUSTED_TOOLS_SANDBOX=required`, so a worker that cannot set that up
refuses to run the tools instead of running them with its own authority;
the worker logs the sandbox it got at startup
(`[ingest] untrusted-tool sandbox: isolated ...`). Files the tools write are
read back only if they are plain files the sandbox user created.

The matter page shows each document's scan status and whether text was
extracted, polls while a scan is in progress, and offers **Scan again** for an
`error` and **Start scan** for an upload with no result after a few minutes
(for example when the worker wasn't running). Only a `clean` document has a
Download button; `infected` ones are flagged in red.

**Locally on Windows** none of `clamscan`, `pdftotext`/`pdfinfo` or
`python3` + python-docx is installed by default, so uploads end as "Not
scanned" with a note saying which tool is missing; the worker logs what it
found at startup. Because the gate fails closed, such uploads can then be
neither downloaded nor read by skill runs (runs list them as not reviewed).
To exercise skill runs on uploaded documents locally, run the worker where
ClamAV, poppler-utils and python-docx are installed (WSL, or the
`Dockerfile.worker` image).

### How skill runs read matter documents

When a run starts, `src/services/skill-runner/document-input.ts` builds the
first message from every document on the matter that scanned clean, read at
its scanned version, in upload order:

- **PDFs** (scanned ones included) are attached as PDF document blocks, and
  **JPEG/PNG/GIF/WebP images** as image blocks, so the model reads pages,
  stamps, signatures and handwriting itself. Each is preceded by a label with
  its number, file name, type and version, so reports cite documents by name.
  The inventory after them also gives each document's id, which tools that
  open a matter document (`render_and_qa_docx`, the form and packet tools)
  take, and the matter section states the date of the run (UTC), which
  skills use for letter dates and deadline margins.
- **Word, text and other files** are attached as their extracted text.
- Everything has to fit the API's per-request limits (32 MB request, 600 PDF
  pages, the image size and count rules) and a 550,000-token share of the
  context window, checked with the token-counting endpoint. What doesn't fit
  falls back to its extracted text if there is room, and otherwise is listed
  as **not reviewed** with the reason, and the model is told to report it as
  such rather than guess. The run never fails just because the case file is
  big. Infected documents are left out and listed as excluded; documents not
  scanned yet or that could not be scanned are left out and listed as not
  reviewed, with the reason.
- Attachments get at most 24 MB of the 32 MB request, or 16 MB for skills
  whose tools keep adding to every later request (`render_and_qa_docx`
  page images, `web_fetch` PDFs). The runner measures each request before
  sending it: past 26 MB it tells the model to finish, `render_and_qa_docx`
  stops adding pages before 30 MB, and a request over 32 MB is never sent
  (the run fails with a message saying so rather than the API's bare 413).
- If the API rejects the attached files on the first request (a 400, or a
  413 for size), the run retries once with every document as extracted text.
- How each document was given to the model is stored on the run, in
  `skill_runs.input_snapshot.documentInput`.

Every loop iteration resends the documents, so the first message carries a
prompt-cache breakpoint; after the first request they are billed as cache
reads.

### How a skill run talks to the model

`src/services/skill-runner/run.ts`, following Anthropic's current guidance
for this model:

- **Model:** Claude Opus 5.5 (`claude-opus-5-5`), adaptive thinking, effort
  `high` (this model's API default is `medium`). Every turn is **streamed**,
  which the SDK requires for long outputs, with a per-turn output cap of
  64,000 tokens by default; drafting skills raise it to 128,000 with
  `maxTokens` in their module.
- **Never a truncated report:** a turn that stops at the output cap is
  discarded (its report or tool call is never used) and the model is told to
  take the turn again; a third truncation fails the run with a message
  naming the setting to raise.
- **Refusal fallback:** requests carry the server-side fallback beta
  (`fallbacks: "default"`), so if a safety classifier declines a request the
  API reruns it on Anthropic's recommended fallback model instead of the run
  failing. Which model served each run is recorded.
- **Prompt caching:** the system prompt (SKILL.md, references, practice
  profile) and the first message (the matter documents) each carry a cache
  breakpoint, and the growing tail of the loop is cached automatically.
  Review skills use the 5-minute cache; drafting and research skills, whose
  turns can run longer than 5 minutes, use the 1-hour cache.
- **Bounded:** each skill has a cap on model requests (`maxIterations`,
  default 12) and every run a 3-hour wall clock. The model is told to submit
  what it has two requests before the cap, or when the conversation nears
  the context window (700,000 tokens, measured from the request's last
  sampling iteration in `usage.iterations`, since the top-level usage of a
  turn that ran web tools adds up every server-side iteration) or the 32 MB
  request limit. A turn the API stops with `model_context_window_exceeded`
  (its own web-tool loop outgrew the window) is dropped like a truncated
  one and the model is asked for its report; the third such turn fails the
  run.
- **Short database transactions:** the worker claims a run (queued to
  running) in one transaction, loads its inputs in another, and records the
  result in a third, instead of holding one open for the whole run. The
  matter page now shows "running" while a run works. The pg-boss job for a
  run expires after 4 hours, and a run a crashed worker left "running" is
  failed by the stuck-run sweep (see "Stuck runs, Retry, and worker
  shutdown").
- **Audit:** `skill_runs.input_snapshot.modelRun` holds the model, which
  model(s) actually served the run, stop reasons, and token and web-tool
  usage.

### Generated Word documents

Drafting skills (declarations, briefs, memos, question sets) produce their
deliverable with the generic `generate_document` tool: the model fills in a
structured spec (`src/services/skill-runner/document-spec.ts`) and
`src/services/docx-generator/templates/make_document.py` (python-docx)
builds a firm-neutral document from it: Times New Roman 12, 1 inch margins,
justified body, page numbers, optional caption, counsel block, court
heading, tables, signature blocks and a confidentiality banner. The .docx is
stored on the matter as a `generated_draft` document; `render_and_qa_docx`
then shows the model the rendered pages (LibreOffice + pdftoppm, in the
sandbox described under "Uploads", with a LibreOffice profile that never
updates links or runs macros) so it can fix layout problems before it
reports. It also renders a clean Word document already on the matter, but
only one whose package declares itself WordprocessingML
(`[Content_Types].xml`, checked in `src/lib/documents/ooxml.ts`), never
another zip renamed `.docx`. The report names the document by id,
and the runner rejects a report that names a document the run did not
generate. Each generation saves a new document, so superseded drafts from
the same run stay in the documents list.

Some skills produce their deliverable another way:

- **Firm scripts.** I-130 expedite build, the asylum fee proof packet and
  EOIR written pleadings run adapted copies of the firm's own generator
  scripts (`src/services/docx-generator/templates/<skill>/`), so the
  layout is the firm's exactly. The fee packet produces a filing-ready PDF
  and the same packet as a Word file.
- **Filled government forms.** The asylum packet build (I-589), VAWA packet
  build (I-360, I-485, I-765) and I-90 packet build (I-90, G-28) fill the
  official fillable PDFs with pypdf. The blank form is the one the attorney
  uploaded to the matter, or else the current one the app downloads from
  the form's uscis.gov page; a download is written to the run's
  verification log with its hash and scanned with ClamAV before anything
  opens it, and one that does not scan clean is not used. Signature fields
  are never filled, and the filled form stays fillable.
- **Corrected copies.** Orthography check does not rebuild the author's
  file: its `make_corrected_copy` tool edits only the text of each fix in
  the uploaded Word or text file (Word: directly or as tracked changes), and
  the report lists what the extracted text left out (text boxes, footnotes,
  comments) as not checked.

### Firm identity

The firm's skills were written for one firm and name it, its attorney and
its contact details. Each tenant enters its own on the **Firm** page
(`/firm`): letterhead details (legal name, address lines, phone, fax, email,
website, an optional licensure line) and a roster of attorneys and
accredited representatives (name, title, role, bar state and number, EOIR
ID, email, default signer), each with an optional signature image. Only
owner/admin and attorney users can change any of it, and every change is
audited (see "Audit log").

- **Skill runs.** A run stores the firm identity it was queued with in
  `skill_runs.input_snapshot.firmIdentity`, and its system prompt ends with
  a FIRM IDENTITY section telling the model to use this firm and its default
  signer (or the roster member the case note names) wherever the skill text
  names the original firm, its attorney or its contact details. Missing
  details become bracketed placeholders such as [FIRM NAME], and the report
  flags that firm identity setup is incomplete.
- **Generated letters.** The I-130 expedite letter's letterhead and signature
  block are filled in by the app from the firm identity, never by the model
  (`src/services/docx-generator/templates/i130-expedite/`, an adapted copy of
  the skill's script): the signer's signature image when one is on file,
  otherwise a `/s/` line, or blank space when the case note asks for a wet
  signature. Each use of a signature image is audited as
  `firm_signature.applied`. The asylum fee proof packet's counsel block,
  signature blocks and certificate of service signer are filled the same way
  (`src/services/docx-generator/templates/asylum-fee-proof-packet/`, an
  adapted copy of the skill's `scripts/fee_packet.py`); its PDF and Word file
  each record `firm_signature.applied` when the signature image is used.
  Written pleadings take their counsel block and signer from the firm
  identity too, with the firm's bare signature line for ink unless the case
  note asks for the pleadings to be signed.
- **Other drafts and forms.** A document built with `generate_document`
  prints a letterhead only when the model asks for the firm letterhead,
  which the app fills from the firm identity (for example, the closing
  statement's letter); any other counsel or signature lines in such drafts are written from
  the FIRM IDENTITY section and carry no signature image. The form tools
  fill preparer and representative fields from the firm identity and refuse
  firm or roster details typed by the model.
- **Signature images** are PNG or JPEG up to 512 KB and 2400 x 1200 px,
  uploaded through the app (not straight to S3), checked from their content,
  and stored re-encoded without metadata under
  `tenants/<tenant>/firm-signatures/` in the documents bucket. They take this
  stricter image-only validation instead of the ClamAV scan (the reasons are
  in `src/lib/firm-identity/signature-image.ts`), so they work without the
  worker. The browser sees one only as a 60-second preview, and only for
  owner/admin and attorney users. Removing a signature or a roster entry
  removes the app's reference to the image; the object itself stays in S3,
  because the app's IAM user has no delete permission. Add an S3 lifecycle
  rule (or `s3:DeleteObject` and a cleanup step) if removed images must be
  purged.

### Web research and the verification log

The research skills (country-conditions research, legal-argument research),
and the skills that verify authority or filing rules on the web (bench memo,
EOIR filing compliance, motion self-review, evidence organizer, I-90 packet
review, the asylum and VAWA packet builds), use
the API's server-side **web search** and **web fetch** tools; Anthropic runs
them, the app executes nothing. They are pinned to direct calls
(`allowed_callers: ["direct"]`): the tools' default "dynamic filtering" runs
results through Anthropic-hosted code execution, which is not eligible for
Zero Data Retention. The model is told never to put client names,
A-numbers or other identifiers in a search query.

As each response arrives the runner writes every URL the tools returned to
`skill_runs.verification_log`: pages fetched (with the time retrieved, title
and a content hash) and search results (with the query). The model cannot
add to it. Under every run the matter page lists what was retrieved, and
marks every URL the report cites as retrieved in this run, seen only as a
search result, or not retrieved (cited from the case file or from memory),
so a source the model did not actually open is visible as such. Web search
is billed per search in addition to tokens.

The app's own `fetch_uscis_page` tool (uscis.gov, justice.gov,
travel.state.gov) follows redirects by hand, at most 5, and only to https
URLs on that same list; a redirect anywhere else stops the fetch, and is
logged as failed. It reads at most 2 MB of a page. Its log entry names the
page the content came from, the URL the model asked for when that differs,
and every redirect in between. `fetch_ecfr_section` (the filing compliance
check and motion self-review) reads one CFR section's current text through
the eCFR's API, since the eCFR's web pages turn automated clients away, and
logs each call the same way.

### Running document generation locally (I-130 expedite build and drafting skills)

The same applies to every skill with `generate_document` or
`render_and_qa_docx`: locally the tool returns the "not installed" error to
the model, which then reports the document as not generated (an empty
document id) instead of the run producing a file.

I-130 expedite build shells out to `python3`, `soffice` (LibreOffice headless), and
`pdftoppm` (poppler-utils) — see `src/services/docx-generator/generate.ts`.
**None of these are installed by default on Windows dev machines and this
wasn't set up as part of the build.** Without them, triggering
`i130-expedite-build` will fail with a clear "binary not found" error at the
`generate_docx` step (everything before that — the live USCIS verification
fetches — still works, since those only need network access). To actually
test the docx pipeline locally, either:

- Install Python 3 + `pip install -r requirements.txt` + LibreOffice +
  poppler-utils directly (requirements.txt also brings pypdf for the form
  fillers, and pdfplumber, Pillow, numpy and reportlab for the asylum fee
  proof packet, which also needs `qpdf`; the form tools' uscis.gov downloads
  need `clamscan`, and are refused without it), or
- Run it inside a Linux container/WSL that has all three, or
- Wait until this deploys to the Fly.io worker (see below), which bundles
  them by design.

## 3. What's deliberately not built yet

Per the architecture plan, this is a first slice, not the full product:

- 26 of the firm's 29 skills are wired up as matter skills; all 29 are in
  `skills-content/`, copied from the firm's two Claude plugins.
  `docs/ADDING_A_SKILL.md` section 7 lists each one's tools and limits.
  The other 3 are not matter skills: `cold-start-interview` and `customize`
  are replaced by the Practice Profile pages, and `eoir-weekly-update` is
  the source for the legal-update monitoring job below, not built yet.
  Wiring or changing a skill is the recipe in `docs/ADDING_A_SKILL.md`.
- The skills' new Python generators and form fillers (the asylum fee proof
  packet, written pleadings, the orthography corrected copy, and the I-589,
  VAWA and I-90 form fillers) have not run yet anywhere: there was no
  Python where they were written. Generate one of each on the worker image
  before relying on them.
- A run reads the matter's documents and its case note, not earlier runs'
  reports. Skills that build on another skill's output (bench memo, brief
  draft, declarations, direct exam, the asylum packet build) ask for it in
  their case note; a Word document a skill generated is a matter document,
  so later runs do read it.
- Skill runs now execute in the `npm run worker` process via pg-boss (see
  above) instead of inline in the request, so there's real concurrency
  across runs. There's no automatic retry on failure by design, only the
  Retry button, and stuck runs are failed by the scheduled sweep (see
  "Stuck runs, Retry, and worker shutdown"), but there is no alerting yet:
  nobody is notified when runs fail or the worker is down, beyond the run
  status on the matter page and the worker's logs. The worker still needs
  `python3`/`soffice`/`pdftoppm` (and `qpdf` for the fee packet) on `PATH`
  to generate documents; see "Running document generation locally" above
  for the same local binary dependency, now living in the worker process
  instead of the web process.
- No self-serve signup/billing — tenants are onboarded by hand (create their
  Clerk organization, they sign up, done).
- No automated form/law-change monitoring job yet — re-run `customize` /
  `cold-start-interview`-equivalent practice-profile edits by hand for now.
  (`i130-expedite-build` does its own per-run live verification against
  uscis.gov, which is a different, narrower thing — see the plan's "Staying
  Current" section.)
- Upload scanning is ClamAV signature scanning only (see "Uploads: malware
  scan and text extraction"): no sandboxed detonation and no OCR. Each scan
  runs `clamscan`, which loads the full signature database every time (tens
  of seconds, about 1 GB of RAM); a `clamd` daemon is the next step if
  upload volume grows. Documents scanned before `s3_version_id` existed
  have no pinned version and are read at the key's current object.
- No override to download or analyze a document that could not be scanned
  (an attorney-only, separately audited release would be the way to add
  one).

## 4. Deployment (Fly.io)

**This is a staging/test deploy path — use synthetic data only.** Real
client PII (asylum narratives, medical/criminal history, A-numbers) should
not go through this until the security baseline in the architecture plan is
actually done: Anthropic Zero Data Retention applied for, upload malware
scanning verified end to end on the deployed worker (ClamAV is wired in, see
"Uploads: malware scan and text extraction", but it has never run outside a
container build), a verified backup/restore drill, and a written
incident-response procedure.

Two Fly apps, same org: `Dockerfile` (the Next.js server) and
`Dockerfile.worker` (Node + Python3 + LibreOffice + poppler-utils + qpdf + ClamAV;
this is also the first environment where `i130-expedite-build`'s docx
generation, the upload malware scan and text extraction can actually run;
those binaries were never available on a local Windows dev machine). The
worker image fetches ClamAV signatures at build time, refreshes them at every
container start, and keeps them fresh with `freshclam` in daemon mode; the
comment in `Dockerfile.worker` explains the tradeoff. `fly.worker.toml` sizes
the worker VM at 2 GB because each scan loads the signature database into
memory.

1. Create a Fly.io account and install `flyctl`, then `fly auth login`.
2. Do "1. Create the external accounts" above for Neon, Clerk, AWS, and
   Anthropic if you haven't already — you're about to hand their values to
   Fly as secrets.
3. `fly apps create <a-unique-web-app-name>` and
   `fly apps create <a-unique-worker-app-name>` (Fly app names are global,
   so pick something unlikely to collide). Put each into the `app = "..."`
   line of `fly.toml` and `fly.worker.toml` respectively, replacing the
   `REPLACE-WITH-...` placeholder.
4. Set secrets on **both** apps — `DATABASE_URL`, `QUEUE_DATABASE_URL`,
   `ANTHROPIC_API_KEY`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`,
   `AWS_SECRET_ACCESS_KEY`, `S3_DOCUMENTS_BUCKET` — both the web app
   (enqueues skill runs) and the worker (executes them, uploads generated
   documents) need all of these:
   ```bash
   fly secrets set -a <web-app-name>    DATABASE_URL=... QUEUE_DATABASE_URL=... ANTHROPIC_API_KEY=... AWS_REGION=... AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... S3_DOCUMENTS_BUCKET=...
   fly secrets set -a <worker-app-name> DATABASE_URL=... QUEUE_DATABASE_URL=... ANTHROPIC_API_KEY=... AWS_REGION=... AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... S3_DOCUMENTS_BUCKET=...
   ```
   Then, web app only:
   ```bash
   fly secrets set -a <web-app-name> CLERK_SECRET_KEY=... CLERK_WEBHOOK_SECRET=placeholder-until-step-7
   ```
5. Deploy both, **worker first**:
   ```bash
   fly deploy -c fly.worker.toml
   fly scale count 1 -a <worker-app-name>
   fly deploy -c fly.toml --build-arg NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=<your real publishable key>
   ```
   The worker's deploy runs `npm run release` first (`release_command` in
   `fly.worker.toml`): `db:migrate`, then `db:seed-skills`, against the
   database in its secrets. If either fails, that deploy stops and nothing
   new runs. Deploying the worker first means the schema is migrated before
   either app's new code runs; do the same on every later deploy.
   (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` must be the real key at build time —
   Next.js inlines `NEXT_PUBLIC_*` vars into the client bundle. It's meant to
   be public, unlike the secret keys above, which are only ever set as Fly
   secrets and never passed as a build arg.)
6. Check the release step in the deploy output ("Running release command"
   with the migrations and the seeded skill versions). To run it by hand
   instead, from your own machine with `.env.local`'s `DATABASE_URL`
   pointed at the same Neon database: `npm run db:migrate` then
   `npm run db:seed-skills`, before deploying either app.
7. Note the web app's URL (`https://<web-app-name>.fly.dev`). Back in the
   Clerk dashboard, add the webhook endpoint at
   `https://<web-app-name>.fly.dev/api/webhooks/clerk`, subscribed to
   `organization.*` and `organizationMembership.*`. Copy the real signing
   secret and `fly secrets set CLERK_WEBHOOK_SECRET=<real value> -a <web-app-name>`.
8. Open the app, sign up, create your firm's organization. If the tenant
   doesn't get created, the app's first-load message will say so — that
   means the webhook from step 7 isn't reaching it yet.

Then run through "2. First-time local setup" step 3-4 against the deployed
app (Practice Profile, a synthetic test matter, a skill run) to confirm
everything works end to end, including `i130-expedite-build`'s docx
generation this time. Also upload a synthetic PDF and a `.docx` and check
that both reach "Scan clean" with text extracted, and upload the standard
EICAR test file (a harmless string every antivirus flags on purpose) to
confirm it is marked infected and its download is blocked. `fly logs -a
<worker-app-name>` shows the worker's startup check of clamscan, pdftotext,
python-docx and LibreOffice, including the signature database date and the
LibreOffice version, and the line `[ingest] untrusted-tool sandbox:`, which
must say `isolated`; anything else means every scan and render is refused
(`UNTRUSTED_TOOLS_SANDBOX=required`) until the cause it names is fixed.

To check the shutdown and stuck-run handling, start a skill run and, while
it shows "running", restart the worker machine (`fly machine restart <id>
-a <worker-app-name>`): the logs should show the worker waiting for the run
and then marking it failed, and the run should show the shutdown message
and a working Retry button. A worker that dies without a clean shutdown
(for example an out-of-memory kill) is covered by the sweep instead: such a
run is failed within about 15 minutes, and the logs show `stuck-run sweep
failed SkillRun`.
