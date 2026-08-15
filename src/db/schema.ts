import {
  pgTable,
  pgEnum,
  uuid,
  text,
  timestamp,
  jsonb,
  boolean,
  integer,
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
  mimeType: text("mime_type"),
  sizeBytes: integer("size_bytes"),
  version: integer("version").notNull().default(1),
  extractedText: text("extracted_text"),
  sensitivityTag: text("sensitivity_tag"), // e.g. "medical", "criminal", "minor", null
  malwareScanStatus: text("malware_scan_status").notNull().default("pending"), // pending|clean|infected|error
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
  action: text("action").notNull(), // e.g. "document.download", "practice_profile.confirm"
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
