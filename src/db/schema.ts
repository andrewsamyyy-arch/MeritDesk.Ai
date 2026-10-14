import {
  pgTable,
  pgEnum,
  uuid,
  text,
  timestamp,
  jsonb,
  integer,
  boolean,
  date,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const membershipRoleEnum = pgEnum("membership_role", [
  "owner_admin",
  "attorney",
  "paralegal",
  "read_only",
]);

export const practiceProfileStatusEnum = pgEnum("practice_profile_status", [
  "draft",
  "pending_confirmation",
  "active",
  "superseded",
]);

export const matterPartyRoleEnum = pgEnum("matter_party_role", [
  "petitioner",
  "beneficiary",
  "respondent",
  "derivative",
  "witness",
]);

export const documentTypeEnum = pgEnum("document_type", [
  "uploaded_evidence",
  "generated_draft",
  "final_docx",
  "receipt_notice",
  "other",
]);

export const skillRolloutStatusEnum = pgEnum("skill_rollout_status", [
  "draft",
  "canary",
  "ga",
  "deprecated",
]);

export const skillRunStatusEnum = pgEnum("skill_run_status", [
  "queued",
  "running",
  "needs_input",
  "completed",
  "failed",
]);

export const firmAttorneyRoleEnum = pgEnum("firm_attorney_role", ["attorney", "accredited_representative"]);

// ---------------------------------------------------------------------------
// Tenant / Membership
// ---------------------------------------------------------------------------

export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  clerkOrgId: text("clerk_org_id").notNull(),
  subscriptionTier: text("subscription_tier").notNull().default("standard"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  slugIdx: uniqueIndex("tenants_slug_idx").on(t.slug),
  clerkOrgIdx: uniqueIndex("tenants_clerk_org_idx").on(t.clerkOrgId),
}));

export const memberships = pgTable("memberships", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(), // Clerk user id
  role: membershipRoleEnum("role").notNull().default("paralegal"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantUserIdx: uniqueIndex("memberships_tenant_user_idx").on(t.tenantId, t.userId),
  tenantIdx: index("memberships_tenant_idx").on(t.tenantId),
}));

// ---------------------------------------------------------------------------
// Practice Profile (versioned) — the app-side equivalent of PRACTICE_PROFILE.md
// ---------------------------------------------------------------------------

export const practiceProfileVersions = pgTable("practice_profile_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  versionNumber: integer("version_number").notNull(),
  status: practiceProfileStatusEnum("status").notNull().default("draft"),
  // Structured config: risk posture per case type, evidence/element standards,
  // house style, escalation rules, template pointers.
  profileJson: jsonb("profile_json").notNull(),
  // Rendered Markdown injected verbatim into skill system prompts.
  renderedMarkdown: text("rendered_markdown"),
  diffFromPrevious: jsonb("diff_from_previous"),
  proposedBy: text("proposed_by"), // Clerk user id
  confirmedBy: text("confirmed_by"), // Clerk user id
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantIdx: index("practice_profile_versions_tenant_idx").on(t.tenantId),
  tenantVersionIdx: uniqueIndex("practice_profile_versions_tenant_version_idx").on(
    t.tenantId,
    t.versionNumber
  ),
  // At most one active version per tenant (0006_rls_tenant_setting.sql).
  // confirmVersion also serializes on the tenant's profile lock
  // (src/lib/practice-profile/service.ts); this holds even if a path skips it.
  oneActiveIdx: uniqueIndex("practice_profile_versions_one_active_idx")
    .on(t.tenantId)
    .where(sql`"status" = 'active'`),
}));

// ---------------------------------------------------------------------------
// Firm identity: the letterhead and the attorney/representative roster that
// skill runs and document generators use in place of the firm the skills
// were written for (src/lib/firm-identity/service.ts). Kept out of the
// practice profile on purpose: roster rows need stable ids (a generator
// names its signer by id, a signature belongs to one row), signature
// storage keys must never reach a rendered prompt, and contact details
// change on their own schedule, without the profile's propose/confirm cycle.
// ---------------------------------------------------------------------------

export const firmIdentities = pgTable("firm_identities", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  legalName: text("legal_name").notNull(),
  // Street, suite, city/state/ZIP, one entry per letterhead line.
  addressLines: jsonb("address_lines").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  phone: text("phone"),
  fax: text("fax"),
  email: text("email"),
  website: text("website"),
  // Optional line some letterheads print under the address (e.g. where the
  // firm's attorneys are licensed), exactly as the firm prints it.
  licensureLine: text("licensure_line"),
  updatedBy: text("updated_by").notNull(), // Clerk user id
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  // One identity per tenant.
  tenantIdx: uniqueIndex("firm_identities_tenant_idx").on(t.tenantId),
}));

export const firmAttorneys = pgTable("firm_attorneys", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  fullName: text("full_name").notNull(),
  title: text("title"),
  role: firmAttorneyRoleEnum("role").notNull().default("attorney"),
  barState: text("bar_state"),
  barNumber: text("bar_number"),
  eoirId: text("eoir_id"),
  email: text("email"),
  isDefaultSigner: boolean("is_default_signer").notNull().default(false),
  // The signature image (PNG or JPEG), stored by the server under
  // tenants/<tenant>/firm-signatures/ after image-only validation and
  // re-serialization (src/lib/firm-identity/signature-image.ts). Never
  // served to the browser except as a short-lived preview URL for
  // owner_admin/attorney users; generators read it with getSignerSignature.
  // All null when no signature is on file.
  signatureS3Bucket: text("signature_s3_bucket"),
  signatureS3Key: text("signature_s3_key"),
  signatureS3VersionId: text("signature_s3_version_id"),
  signatureMediaType: text("signature_media_type"), // image/png | image/jpeg
  signatureSizeBytes: integer("signature_size_bytes"),
  // sha256 (hex) of the stored bytes; every read is checked against it.
  signatureSha256: text("signature_sha256"),
  signatureWidthPx: integer("signature_width_px"),
  signatureHeightPx: integer("signature_height_px"),
  signatureUploadedBy: text("signature_uploaded_by"), // Clerk user id
  signatureUploadedAt: timestamp("signature_uploaded_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantIdx: index("firm_attorneys_tenant_idx").on(t.tenantId),
  // At most one default signer per tenant.
  oneDefaultSignerIdx: uniqueIndex("firm_attorneys_one_default_signer_idx")
    .on(t.tenantId)
    .where(sql`"is_default_signer" = true`),
}));

// ---------------------------------------------------------------------------
// Client / Matter / MatterParty
// ---------------------------------------------------------------------------

export const clients = pgTable("clients", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  fullName: text("full_name").notNull(),
  aNumber: text("a_number"),
  dateOfBirth: text("date_of_birth"), // stored as ISO date string; no time zone semantics needed
  countryOfBirth: text("country_of_birth"),
  primaryLanguage: text("primary_language"),
  contactEmail: text("contact_email"),
  contactPhone: text("contact_phone"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantIdx: index("clients_tenant_idx").on(t.tenantId),
}));

export const matters = pgTable("matters", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  caseType: text("case_type").notNull(), // one of MATTER_CASE_TYPES in src/lib/matters/case-types.ts (older rows may hold free text)
  status: text("status").notNull().default("open"), // one of MATTER_STATUSES in src/lib/matters/details.ts
  venue: text("venue"), // one of MATTER_VENUES in src/lib/matters/details.ts (older rows may hold free text)
  circuit: text("circuit"),
  court: text("court"),
  ntaDate: text("nta_date"),
  oneYearClockDate: text("one_year_clock_date"),
  nextHearingDate: text("next_hearing_date"),
  assignedAttorneyUserId: text("assigned_attorney_user_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantIdx: index("matters_tenant_idx").on(t.tenantId),
}));

export const matterParties = pgTable("matter_parties", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  matterId: uuid("matter_id").notNull().references(() => matters.id, { onDelete: "cascade" }),
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  role: matterPartyRoleEnum("role").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantIdx: index("matter_parties_tenant_idx").on(t.tenantId),
  matterIdx: index("matter_parties_matter_idx").on(t.matterId),
  matterClientRoleIdx: uniqueIndex("matter_parties_matter_client_role_idx").on(
    t.matterId,
    t.clientId,
    t.role
  ),
}));

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------

export const documents = pgTable("documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  matterId: uuid("matter_id").notNull().references(() => matters.id, { onDelete: "cascade" }),
  type: documentTypeEnum("type").notNull(),
  fileName: text("file_name").notNull(),
  s3Key: text("s3_key").notNull(),
  s3Bucket: text("s3_bucket").notNull(),
  // The S3 object version every read of this document uses: for an upload,
  // the version the malware scan read (set with the "clean" result), so bytes
  // PUT to the key afterwards through a still-valid upload URL are never
  // downloaded or given to a skill run; for a generated document, the
  // version the app wrote. Null without bucket versioning, and for rows
  // scanned before this column existed (those read the key's current object).
  s3VersionId: text("s3_version_id"),
  mimeType: text("mime_type"),
  sizeBytes: integer("size_bytes"),
  version: integer("version").notNull().default(1),
  // Written by the document-ingest job (src/services/ingest/ingest.ts): pdftotext
  // for PDFs, python-docx for .docx, a plain decode for text files. Capped in size.
  extractedText: text("extracted_text"),
  sensitivityTag: text("sensitivity_tag"), // e.g. "medical", "criminal", "minor", null
  malwareScanStatus: text("malware_scan_status").notNull().default("pending"), // pending|clean|infected|error
  // PDF page count from pdfinfo, set by the ingest job; the skill runner uses
  // it to stay under the API's per-request page limit.
  pageCount: integer("page_count"),
  // Plain-language outcome detail from the ingest job: the virus signature
  // when infected, or why scanning or text extraction did not happen. Null
  // when everything succeeded.
  ingestionNote: text("ingestion_note"),
  // When the ingest job was last queued for this document. The matter page
  // treats a pending document as stalled a few minutes after this (or after
  // created_at, if it was never queued) and offers to queue it again.
  ingestQueuedAt: timestamp("ingest_queued_at", { withTimezone: true }),
  // When the ingest job last finished with this document (any outcome). Null
  // while it has never run, which is how the UI tells "queued" from "done".
  ingestedAt: timestamp("ingested_at", { withTimezone: true }),
  uploadedBy: text("uploaded_by").notNull(), // Clerk user id
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantIdx: index("documents_tenant_idx").on(t.tenantId),
  matterIdx: index("documents_matter_idx").on(t.matterId),
}));

// ---------------------------------------------------------------------------
// SkillDefinition / SkillRun
// ---------------------------------------------------------------------------

export const skillDefinitions = pgTable("skill_definitions", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(), // e.g. "claim-evaluation", "packet-review"
  version: integer("version").notNull(),
  contentHash: text("content_hash").notNull(),
  skillMarkdown: text("skill_markdown").notNull(),
  // The references/*.md files this version inlines into the system prompt
  // ([{ path, content }], sorted by path), stored by the seed alongside
  // skill_markdown so a run sends exactly the content content_hash covers,
  // whatever the worker image has on disk. Null for versions seeded before
  // this column existed; runs of those read the files from disk and check
  // them against content_hash (src/services/skill-runner/run.ts).
  referenceFiles: jsonb("reference_files"),
  outputJsonSchema: jsonb("output_json_schema").notNull(),
  requiredTools: jsonb("required_tools").notNull().default(sql`'[]'::jsonb`),
  rolloutStatus: skillRolloutStatusEnum("rollout_status").notNull().default("draft"),
  canaryPercentage: integer("canary_percentage").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  nameVersionIdx: uniqueIndex("skill_definitions_name_version_idx").on(t.name, t.version),
}));

export const skillRuns = pgTable("skill_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  matterId: uuid("matter_id").notNull().references(() => matters.id, { onDelete: "cascade" }),
  skillDefinitionId: uuid("skill_definition_id").notNull().references(() => skillDefinitions.id),
  skillName: text("skill_name").notNull(),
  skillVersion: integer("skill_version").notNull(),
  status: skillRunStatusEnum("status").notNull().default("queued"),
  // Which PracticeProfileVersion + which document versions fed this run, for reproducibility.
  inputSnapshot: jsonb("input_snapshot").notNull(),
  structuredOutput: jsonb("structured_output"),
  verificationLog: jsonb("verification_log").notNull().default(sql`'[]'::jsonb`),
  escalationFlags: jsonb("escalation_flags").notNull().default(sql`'[]'::jsonb`),
  transcriptS3Key: text("transcript_s3_key"),
  errorMessage: text("error_message"),
  requestedBy: text("requested_by").notNull(), // Clerk user id
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantIdx: index("skill_runs_tenant_idx").on(t.tenantId),
  matterIdx: index("skill_runs_matter_idx").on(t.matterId),
}));

// ---------------------------------------------------------------------------
// AuditLog (append-only)
// ---------------------------------------------------------------------------

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  actorUserId: text("actor_user_id"),
  // One of AUDIT_ACTIONS in src/lib/audit/service.ts (e.g. "document.download",
  // "skill_run.requested"); written only through recordAuditEvent.
  action: text("action").notNull(),
  resourceType: text("resource_type").notNull(),
  resourceId: text("resource_id"),
  before: jsonb("before"),
  after: jsonb("after"),
  ipAddress: text("ip_address"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantIdx: index("audit_logs_tenant_idx").on(t.tenantId),
  createdAtIdx: index("audit_logs_created_at_idx").on(t.createdAt),
}));

// ---------------------------------------------------------------------------
// Legal-update monitoring (src/services/monitoring/): the platform version of
// the eoir-weekly-update skill. legal_update_runs, legal_update_source_checks
// and legal_updates are GLOBAL, one copy for every firm and not tenant data:
// any context may read them, and only the monitor writes them, in service
// context (withServiceContext). RLS enforces both
// (src/db/migrations/0005_legal_updates.sql). legal_update_reviews is tenant
// data under the usual tenant_isolation policy: which items a firm's
// attorneys have reviewed, with their notes.
// ---------------------------------------------------------------------------

export const legalUpdateStatusEnum = pgEnum("legal_update_status", [
  // Listed when the source was first checked: already published before the
  // monitor started watching, so never shown or counted as new.
  "baseline",
  // New, waiting for its summary (the run's summary budget ran out, or the
  // linked document has not been read yet).
  "pending_summary",
  // Summarized from the fetched text, with at least one passage checked
  // against it.
  "published",
  // New, but no summary could be produced (shown with the quoted text only;
  // retried by later runs up to the attempt limit).
  "summary_failed",
  // Read and left out under the source rules in
  // skills-content/eoir-weekly-update/references/sources.md and routing.md
  // (statusReason says why); listed apart, never counted as unreviewed.
  "screened",
  // The same document another source already listed (crossSourceKey).
  "duplicate",
]);

/** One check of every source: the daily schedule or an owner/admin's "Check now". */
export const legalUpdateRuns = pgTable("legal_update_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  trigger: text("trigger").notNull(), // schedule | manual
  status: text("status").notNull().default("running"), // running | completed | failed | interrupted
  pgBossJobId: text("pg_boss_job_id"),
  // Counts only: sources checked and failed, items new, summarized, screened, left pending.
  totals: jsonb("totals"),
  errorMessage: text("error_message"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => ({
  startedAtIdx: index("legal_update_runs_started_at_idx").on(t.startedAt),
}));

/** What one run found at one source, so a failed or partial source is visible on its own. */
export const legalUpdateSourceChecks = pgTable("legal_update_source_checks", {
  id: uuid("id").primaryKey().defaultRandom(),
  runId: uuid("run_id").notNull().references(() => legalUpdateRuns.id, { onDelete: "cascade" }),
  source: text("source").notNull(), // a LegalUpdateSourceKey (src/services/monitoring/sources.ts)
  // baseline (first successful check: everything listed was recorded as
  // already published) | ok | partial | failed | not_checked
  status: text("status").notNull(),
  indexUrls: jsonb("index_urls").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  itemsSeen: integer("items_seen").notNull().default(0),
  newItems: integer("new_items").notNull().default(0),
  revisedItems: integer("revised_items").notNull().default(0),
  // sha256 of the listing text the parser read, to tell a quiet week from an unchanged page.
  indexContentHash: text("index_content_hash"),
  notes: jsonb("notes").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  errorMessage: text("error_message"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => ({
  sourceStartedIdx: index("legal_update_source_checks_source_started_idx").on(t.source, t.startedAt),
  runIdx: index("legal_update_source_checks_run_idx").on(t.runId),
}));

export const legalUpdates = pgTable("legal_updates", {
  id: uuid("id").primaryKey().defaultRandom(),
  source: text("source").notNull(), // a LegalUpdateSourceKey
  // Stable identifier within the source: "ID 4259", "PM 26-07", an FR
  // document number, a court's docket and opinion file. A later version of
  // the same item (its listed text changed) is a new row with the same
  // external_id and a new content_hash, pointing back through revision_of.
  externalId: text("external_id").notNull(),
  // The same document listed by two sources ("fr:2026-01868"); the second is stored as a duplicate.
  crossSourceKey: text("cross_source_key"),
  itemType: text("item_type").notNull(), // LegalUpdateItemType
  title: text("title").notNull(),
  citation: text("citation"),
  officialUrl: text("official_url").notNull(), // https, on the source's host allow list
  listedOnUrl: text("listed_on_url").notNull(),
  // The PDF the monitor reads before summarizing (opinions, memoranda, notices); null when the listing is enough.
  documentUrl: text("document_url"),
  publishedDateText: text("published_date_text"), // exactly as the source states it
  publishedOn: date("published_on", { mode: "string" }), // the stated date, parsed; null when it does not parse
  retrievedAt: timestamp("retrieved_at", { withTimezone: true }).notNull(),
  contentHash: text("content_hash").notNull(),
  // The listing's own text for the item (headnote, title, summary line),
  // quoted verbatim apart from whitespace.
  rawExcerpt: text("raw_excerpt").notNull(),
  // Passages of the linked document, each one cited by the API's citation
  // feature from the fetched PDF itself: [{ label, text, startPage, endPage }].
  documentQuotes: jsonb("document_quotes"),
  // Other facts the listing states (origin, case type, agencies), shown and given to the summarizer.
  listingFacts: jsonb("listing_facts"),
  circuit: text("circuit"), // "5" for a Fifth Circuit opinion; null otherwise
  courtWeight: text("court_weight"), // the Weight line routing.md prescribes
  aiSummary: text("ai_summary"),
  summaryModel: text("summary_model"),
  summarizedAt: timestamp("summarized_at", { withTimezone: true }),
  topics: text("topics").array().notNull().default(sql`'{}'::text[]`), // routing.md topic keys
  // Registered skill names this item matters to (src/services/monitoring/routing.ts).
  affectedSkills: text("affected_skills").array().notNull().default(sql`'{}'::text[]`),
  // Why each skill is affected, the passages the summary rests on, notes
  // against the firm's reference text, and open questions:
  // see LegalUpdateAnalysis in src/services/monitoring/types.ts.
  analysis: jsonb("analysis"),
  status: legalUpdateStatusEnum("status").notNull().default("pending_summary"),
  statusReason: text("status_reason"),
  summaryAttempts: integer("summary_attempts").notNull().default(0),
  revisionOf: uuid("revision_of"),
  firstSeenRunId: uuid("first_seen_run_id").references(() => legalUpdateRuns.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sourceItemHashIdx: uniqueIndex("legal_updates_source_item_hash_idx").on(t.source, t.externalId, t.contentHash),
  statusRetrievedIdx: index("legal_updates_status_retrieved_idx").on(t.status, t.retrievedAt),
  affectedSkillsIdx: index("legal_updates_affected_skills_idx").using("gin", t.affectedSkills),
  crossSourceIdx: index("legal_updates_cross_source_idx").on(t.crossSourceKey),
}));

/** A firm attorney's review of one legal update (one row per firm and item; a later review replaces the note). */
export const legalUpdateReviews = pgTable("legal_update_reviews", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  legalUpdateId: uuid("legal_update_id").notNull().references(() => legalUpdates.id, { onDelete: "restrict" }),
  reviewedBy: text("reviewed_by").notNull(), // Clerk user id
  note: text("note"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantIdx: index("legal_update_reviews_tenant_idx").on(t.tenantId),
  tenantItemIdx: uniqueIndex("legal_update_reviews_tenant_item_idx").on(t.tenantId, t.legalUpdateId),
}));

// ---------------------------------------------------------------------------
// Passim AI (src/services/passim/): a third-party U.S. immigration-law
// research service reached live as a remote MCP server, never mirrored here.
// tenant_passim_settings is tenant data (tenant_isolation, like
// firm_identities); passim_library_status_checks is global and written only by
// the legal-update monitor, like legal_update_runs (migration 0007).
// ---------------------------------------------------------------------------

/**
 * A firm's opt-in to Passim research in its skill runs. Research queries can
 * carry case facts, which makes Passim a processor of the firm's client data,
 * so it is off until an owner/admin turns it on (src/lib/passim/settings.ts,
 * audited). No row means off. A separate table rather than a firm_identities
 * column: that row needs a legal name and is edited by attorneys too, and it
 * renders into every prompt; this is an owner/admin decision about where
 * client data goes.
 */
export const tenantPassimSettings = pgTable("tenant_passim_settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  // PASSIM_DISCLOSURE_VERSION (src/lib/passim/disclosure.ts) of the text shown when the setting last changed.
  disclosureVersion: text("disclosure_version").notNull(),
  updatedBy: text("updated_by").notNull(), // Clerk user id
  // When it was last turned on; kept when it is turned off, so the page can say since when it ran.
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  // One setting per tenant.
  tenantIdx: uniqueIndex("tenant_passim_settings_tenant_idx").on(t.tenantId),
}));

/** One source the Passim library status lists as failed, stale or behind (as Passim reports it). */
export type PassimProblemSource = {
  section: string; // case_sources | reference_sources | statutes | uscis_policy | ...
  code: string;
  name: string;
  grade: string; // Passim's freshness grade or status, verbatim
  reason: string | null;
  lastSuccessfulAt: string | null;
  officialUrl: string | null;
};

/**
 * Passim's library status as its get_corpus_info tool reported it, recorded
 * once per legal-update check (daily), or the failure of that check. Shown on
 * /updates as "Library status".
 */
export const passimLibraryStatusChecks = pgTable("passim_library_status_checks", {
  id: uuid("id").primaryKey().defaultRandom(),
  runId: uuid("run_id").references(() => legalUpdateRuns.id, { onDelete: "set null" }),
  // ok | warning (Passim reports failed or stale sources) | failed (the check itself failed)
  status: text("status").notNull(),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  // The newest decision date across Passim's case sources, as it states it (YYYY-MM-DD).
  latestDecisionDate: text("latest_decision_date"),
  // Reference sources by freshness grade ({ current: 62, aging: 4, failed: 2, ... }), as reported.
  referenceFreshnessGrades: jsonb("reference_freshness_grades").$type<Record<string, number>>(),
  problemSources: jsonb("problem_sources").$type<PassimProblemSource[]>().notNull().default(sql`'[]'::jsonb`),
  // Other figures from the same response (source counts, Visa Bulletin month, USCIS Policy Manual currency).
  summary: jsonb("summary"),
  errorMessage: text("error_message"),
}, (t) => ({
  checkedAtIdx: index("passim_library_status_checks_checked_at_idx").on(t.checkedAt),
}));

// ---------------------------------------------------------------------------
// Relations
// ---------------------------------------------------------------------------

export const tenantsRelations = relations(tenants, ({ many }) => ({
  memberships: many(memberships),
  practiceProfileVersions: many(practiceProfileVersions),
  firmAttorneys: many(firmAttorneys),
  clients: many(clients),
  matters: many(matters),
  documents: many(documents),
  skillRuns: many(skillRuns),
  auditLogs: many(auditLogs),
}));

export const mattersRelations = relations(matters, ({ one, many }) => ({
  tenant: one(tenants, { fields: [matters.tenantId], references: [tenants.id] }),
  parties: many(matterParties),
  documents: many(documents),
  skillRuns: many(skillRuns),
}));

export const matterPartiesRelations = relations(matterParties, ({ one }) => ({
  matter: one(matters, { fields: [matterParties.matterId], references: [matters.id] }),
  client: one(clients, { fields: [matterParties.clientId], references: [clients.id] }),
}));

export const skillRunsRelations = relations(skillRuns, ({ one }) => ({
  matter: one(matters, { fields: [skillRuns.matterId], references: [matters.id] }),
  skillDefinition: one(skillDefinitions, {
    fields: [skillRuns.skillDefinitionId],
    references: [skillDefinitions.id],
  }),
}));
