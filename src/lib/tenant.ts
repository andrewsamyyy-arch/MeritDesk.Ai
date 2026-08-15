import "server-only";
import { auth } from "@clerk/nextjs/server";
import { and, eq } from "drizzle-orm";
import { withServiceContext } from "@/db/client";
import { tenants, memberships } from "@/db/schema";

export class NoActiveTenantError extends Error {}

/**
 * Resolves the signed-in user's Clerk identity into our internal tenant +
 * membership row. This lookup itself runs in service context (translating
 * Clerk's org id into our tenant_id is a single indexed read keyed by an
 * identity Postgres RLS doesn't know about yet) — every subsequent data
 * query must use withTenantContext(tenant.id, ...), never this helper's
 * service context.
 */
export async function getCurrentTenant() {
  const { userId, orgId } = await auth();
  if (!userId) {
    throw new Error("Not signed in");
  }
  if (!orgId) {
    throw new NoActiveTenantError("No active organization selected");
  }

  const tenant = await withServiceContext(async (tx) => {
    const rows = await tx.select().from(tenants).where(eq(tenants.clerkOrgId, orgId)).limit(1);
    return rows[0] ?? null;
  });

  if (!tenant) {
    throw new Error(
      `No tenant record for Clerk org ${orgId} yet. Has the org-sync webhook run for this org?`
    );
  }

  const membership = await withServiceContext(async (tx) => {
    const rows = await tx
      .select()
      .from(memberships)
      .where(and(eq(memberships.tenantId, tenant.id), eq(memberships.userId, userId)))
      .limit(1);
    return rows[0] ?? null;
  });

  if (!membership) {
    throw new Error(`User ${userId} has no membership row for tenant ${tenant.id}`);
  }

  return { tenant, membership, userId };
}
