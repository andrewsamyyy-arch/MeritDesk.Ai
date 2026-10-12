import "server-only";
import { auth } from "@clerk/nextjs/server";
import { and, eq } from "drizzle-orm";
import { withServiceContext } from "@/db/client";
import { tenants, memberships, type membershipRoleEnum } from "@/db/schema";

export class NoActiveTenantError extends Error {}

export type MembershipRole = (typeof membershipRoleEnum.enumValues)[number];

/**
 * Roles that may change a firm's data: create matters, clients and parties,
 * upload and rescan documents, queue and retry skill runs (which spend API
 * budget and write generated documents onto matters), and draft the
 * practice profile. read_only, which the Clerk webhook also assigns to any
 * unrecognized Clerk role (including the default org:member), may only
 * read: open pages and download documents.
 */
export const EDITOR_ROLES: readonly MembershipRole[] = ["owner_admin", "attorney", "paralegal"];

/**
 * Roles that may confirm a practice profile version. The confirmed profile
 * becomes part of the system prompt of every later skill run for the firm,
 * so this is limited to the firm's lawyers and administrators.
 */
export const PROFILE_CONFIRM_ROLES: readonly MembershipRole[] = ["owner_admin", "attorney"];

/**
 * Roles that may edit the firm identity: letterhead details, the attorney
 * roster and its signature images (and see a signature's preview). What is
 * stored there goes onto every document the app generates for the firm, under
 * an attorney's name and signature, so it is limited like profile confirmation.
 */
export const FIRM_IDENTITY_EDIT_ROLES: readonly MembershipRole[] = ["owner_admin", "attorney"];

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
