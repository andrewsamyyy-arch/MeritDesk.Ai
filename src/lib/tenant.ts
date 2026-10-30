import "server-only";
import { auth } from "@clerk/nextjs/server";
import { and, eq, isNull } from "drizzle-orm";
import { withServiceContext } from "@/db/client";
import { tenants, memberships } from "@/db/schema";
import { requireEntitled, type Entitlement } from "@/lib/billing/entitlement";
import { mapClerkRole, type MembershipRole } from "@/lib/roles";

export {
  BILLING_ROLES,
  CONNECTOR_SETTINGS_ROLES,
  EDITOR_ROLES,
  FIRM_IDENTITY_EDIT_ROLES,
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
 * Every mutating Server Action calls this (after getCurrentEntitledTenant)
 * before it touches data; `action` completes the sentence "Your role cannot ...".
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
 *
 * This does not check the firm's billing state: pages render the lock
 * screen themselves (src/app/AppShell.tsx), and the Billing page and its
 * actions must work while the firm is locked. Everything else under
 * src/app/(app) that changes or discloses data starts with
 * getCurrentEntitledTenant below instead.
 */
export async function getCurrentTenant() {
  const { userId, orgId, orgRole } = await auth();
  if (!userId) {
    throw new Error("Not signed in");
  }
  if (!orgId) {
    throw new NoActiveTenantError("No active organization selected");
  }
  return resolveTenantMembership(userId, orgId, orgRole);
}

/**
 * getCurrentTenant plus the billing check (requireEntitled): the first line
 * of every Server Action and route handler under src/app/(app) that
 * changes the firm's data, costs the platform something or discloses data
 * (README "Trial, billing and emails", "The lock"). A locked firm gets an
 * EntitlementLockedError, whose message says to subscribe; the role check
 * (requireRole) follows. `action` completes "... cannot <action> ...".
 */
export async function getCurrentEntitledTenant(action: string) {
  const current = await getCurrentTenant();
  const entitlement: Entitlement = await requireEntitled(current.tenant.id, action);
  return { ...current, entitlement };
}

/** Why resolveTenantMembership found no tenant or no membership; the message is the one getCurrentTenant has always thrown. */
export class TenantResolutionError extends Error {
  constructor(
    readonly reason: "no_tenant" | "no_membership",
    message: string
  ) {
    super(message);
    this.name = "TenantResolutionError";
  }
}

/**
 * The lookup behind getCurrentTenant, for a Clerk identity that did not come
 * from a browser session: the connector (src/services/connector/auth.ts)
 * resolves the user and organization of an OAuth access token through it, so
 * both paths apply the same rules. `orgRole` is the role Clerk gives the user
 * in that organization now, which every requireRole decision uses. A tenant
 * whose organization was deleted (tenants.deleted_at) is treated as
 * missing: nothing reaches a deleted firm.
 */
export async function resolveTenantMembership(userId: string, orgId: string, orgRole: string | null | undefined) {
  const tenant = await withServiceContext(async (tx) => {
    const rows = await tx
      .select()
      .from(tenants)
      .where(and(eq(tenants.clerkOrgId, orgId), isNull(tenants.deletedAt)))
      .limit(1);
    return rows[0] ?? null;
  });

  if (!tenant) {
    throw new TenantResolutionError(
      "no_tenant",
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
    throw new TenantResolutionError("no_membership", `User ${userId} has no membership row for tenant ${tenant.id}`);
  }

  const membership = { ...membershipRow, role: mapClerkRole(orgRole) };
  return { tenant, membership, userId };
}
