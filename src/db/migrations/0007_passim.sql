-- Passim AI (src/services/passim/), a third-party U.S. immigration-law
-- research service the app reaches live as a remote MCP server; none of its
-- library is copied here. Two tables:
--
-- tenant_passim_settings: each firm's opt-in to Passim research in its skill
-- runs (one row per tenant; no row means off). Research queries can carry case
-- facts, so this is the firm's decision about where client data goes, made by
-- an owner/admin and audited (src/lib/passim/settings.ts). Tenant data: the
-- same tenant_isolation policy as every other tenant table, in the nullif form
-- 0006_rls_tenant_setting.sql gave them, at the end of this file. It is its own
-- table rather than a firm_identities column: that row needs a legal name, is
-- edited by attorneys too, and renders into every prompt.
--
-- passim_library_status_checks: Passim's library status (get_corpus_info) as
-- the daily legal-update check recorded it, or that check's failure. GLOBAL,
-- like legal_update_runs (0005_legal_updates.sql): every context may SELECT it,
-- and only service context (withServiceContext) may write it.
CREATE TABLE "passim_library_status_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid,
	"status" text NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"latest_decision_date" text,
	"reference_freshness_grades" jsonb,
	"problem_sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" jsonb,
	"error_message" text
);
--> statement-breakpoint
CREATE TABLE "tenant_passim_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"disclosure_version" text NOT NULL,
	"updated_by" text NOT NULL,
	"enabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "passim_library_status_checks" ADD CONSTRAINT "passim_library_status_checks_run_id_legal_update_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."legal_update_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_passim_settings" ADD CONSTRAINT "tenant_passim_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "passim_library_status_checks_checked_at_idx" ON "passim_library_status_checks" USING btree ("checked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_passim_settings_tenant_idx" ON "tenant_passim_settings" USING btree ("tenant_id");--> statement-breakpoint
ALTER TABLE tenant_passim_settings ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE tenant_passim_settings FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON tenant_passim_settings
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    OR current_setting('app.is_service_role', true) = 'true'
  )
  WITH CHECK (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    OR current_setting('app.is_service_role', true) = 'true'
  );--> statement-breakpoint
ALTER TABLE passim_library_status_checks ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE passim_library_status_checks FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY global_read ON passim_library_status_checks FOR SELECT USING (true);--> statement-breakpoint
CREATE POLICY service_write ON passim_library_status_checks
  FOR ALL
  USING (current_setting('app.is_service_role', true) = 'true')
  WITH CHECK (current_setting('app.is_service_role', true) = 'true');
