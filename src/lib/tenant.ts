import "server-only";
import { auth } from "@clerk/nextjs/server";
import { and, eq } from "drizzle-orm";
import { withServiceContext } from "@/db/client";
import { tenants, memberships } from "@/db/schema";
import { mapClerkRole, type MembershipRole } from "@/lib/roles";

export {
  EDITOR_ROLES,
  FIRM_IDENTITY_EDIT_ROLES,
  PASSIM_SETTING_ROLES,
  PROFILE_CONFIRM_ROLES,
  type MembershipRole,
} from "@/lib/roles";

export class NoActiveTenantError extends Error {}

/** Thrown by requireRole; its message is safe to show to the user. */
export class ForbiddenRoleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ForbiddenRoleError";
  }
}

const ROLE_LABELS: Record<MembershipRole, string> = {
  owner_admin: "owner/admin",
  attorney: "attorney",
  paralegal: "paralegal",
  read_only: "read-only",
};

export function hasRole(membership: { role: MembershipRole }, allowed: readonly MembershipRole[]): boolean {
  return allowed.includes(membership.role);
}

/**
 * Refuses the action unless the membership's role is one of `allowed`.
 * Every mutating Server Action calls this (after getCurrentTenant) before it
 * touches data; `action` completes the sentence "Your role cannot ...".
 */
export function requireRole(
  membership: { role: MembershipRole },
  allowed: readonly MembershipRole[],
  action: string
): void {
  if (!hasRole(membership, allowed)) {
    throw new ForbiddenRoleError(
      `Your role in this firm (${ROLE_LABELS[membership.role] ?? membership.role}) cannot ${action}. Ask a firm administrator to change your role in the organization settings.`
    );
  }
}

/**
 * Resolves the signed-in user's Clerk identity into our internal tenant +
 * membership row. This lookup itself runs in service context (translating
 * Clerk's org id into our tenant_id is a single indexed read keyed by an
 * identity Postgres RLS doesn't know about yet) — every subsequent data
 * query must use withTenantContext(tenant.id, ...), never this helper's
 * service context.
 *
 * The role every requireRole decision uses is the one in the user's Clerk
 * session (orgRole), not memberships.role: Clerk is the source of truth, and
 * the stored copy is written by the org-sync webhook, whose deliveries can
 * fail, be retried hours later or arrive out of order, so a stored role can
 * be stale (an old promotion landing after a demotion). The membership row
 * must still exist: it is how the app knows the user belongs to the tenant.
 */
export async function getCurrentTenant() {
  const { userId, orgId, orgRole } = await auth();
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

  const membershipRow = await withServiceContext(async (tx) => {
    const rows = await tx
      .select()
      .from(memberships)
      .where(and(eq(memberships.tenantId, tenant.id), eq(memberships.userId, userId)))
      .limit(1);
    return rows[0] ?? null;
  });

  if (!membershipRow) {
    throw new Error(`User ${userId} has no membership row for tenant ${tenant.id}`);
  }

  const membership = { ...membershipRow, role: mapClerkRole(orgRole) };
  return { tenant, membership, userId };
}
