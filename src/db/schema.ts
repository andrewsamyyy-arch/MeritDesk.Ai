import {
  pgTable,
  pgEnum,
  uuid,
  text,
  timestamp,
  jsonb,
  integer,
  boolean,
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
  // Only one active version per tenant should exist at a time; enforced in
  // application logic (partial unique index on status='active' is added in
  // the RLS/constraints migration since Drizzle's pgEnum comparisons in
  // partial index predicates require raw SQL).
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
  caseType: text("case_type").notNull(), // e.g. "asylum", "i130", "vawa", "i90", "eoir_motion"
  status: text("status").notNull().default("open"),
  venue: text("venue"), // "asylum_office" | "eoir" | "uscis_service_center" | ...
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
