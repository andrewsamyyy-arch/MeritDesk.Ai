import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { sql } from "drizzle-orm";
import * as schema from "./schema";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not set. Copy .env.example to .env.local and fill it in.");
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

// Unscoped instance — only for operations that are intentionally cross-tenant
// (e.g. the Clerk org-sync webhook creating a new tenant row). Every other
// piece of application code must go through withTenantContext below so that
// Postgres RLS (see src/db/migrations/0001_rls.sql) actually has a
// `app.tenant_id` session variable to check against.
export const db = drizzle(pool, { schema });

/**
 * Runs `callback` inside a transaction with `app.tenant_id` set via SET LOCAL,
 * so RLS policies scope every query to that tenant. This is defense-in-depth
 * alongside explicit `.where(eq(table.tenantId, tenantId))` filters in query
 * code — never rely on RLS as the only isolation layer.
 */
export async function withTenantContext<T>(
  tenantId: string,
  callback: (tx: typeof db) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL app.tenant_id = ${tenantId}`);
    return callback(tx as unknown as typeof db);
  });
}

/**
 * Escape hatch for the small set of legitimately cross-tenant server
 * operations (Clerk org-sync webhook creating a new tenant row, admin
 * scripts). Do NOT use this from request-handling code that operates on
 * behalf of a specific tenant's user — use withTenantContext for that.
 */
export async function withServiceContext<T>(
  callback: (tx: typeof db) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL app.is_service_role = 'true'`);
    return callback(tx as unknown as typeof db);
  });
}
