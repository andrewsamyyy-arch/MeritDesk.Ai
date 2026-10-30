import "server-only";
import { and, eq } from "drizzle-orm";
import type { db } from "@/db/client";
import { memberships, tenants } from "@/db/schema";
import { startTrial } from "@/lib/billing/store";
import { appOrigin, billingUrl, connectUrl } from "@/lib/billing/config";
import { describeErrorForLog } from "@/lib/errors/safe-error";
import type { MembershipRole } from "@/lib/roles";
import { MCP_ENDPOINT_PATH } from "@/services/connector/config";
import { enqueueBillingEmail } from "@/services/queue/billing-jobs";

// A tenant and its memberships from a Clerk organization, in a caller's
// service-context transaction. Two paths lead here: the org-sync webhook
// (src/app/api/webhooks/clerk/route.ts) for every organization event, and
// the create-firm action (src/lib/tenants/create-firm.ts) right after it
// created the organization, so a new firm is usable before the webhook has
// arrived. Both are idempotent: whichever runs second finds the rows.

export type OrganizationSnapshot = { id: string; name: string; slug: string | null };

function fallbackSlug(name: string, clerkOrgId: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "firm";
  return `${base}-${clerkOrgId.replace(/^org_/, "").slice(-8).toLowerCase()}`;
}

/**
 * Inserts the tenant for a Clerk organization, starting its free month
 * (billing.trial_started), or updates the name and slug of one that
 * exists. Returns the row and whether this call created it.
 */
export async function upsertTenantFromOrganization(
  tx: typeof db,
  org: OrganizationSnapshot,
  actorUserId: string
): Promise<{ tenant: typeof tenants.$inferSelect; created: boolean }> {
  const slug = org.slug || fallbackSlug(org.name, org.id);
  const [existing] = await tx.select().from(tenants).where(eq(tenants.clerkOrgId, org.id)).limit(1);
  if (existing) {
    if (existing.name === org.name && existing.slug === slug) return { tenant: existing, created: false };
    const [updated] = await tx
      .update(tenants)
      .set({ name: org.name, slug, updatedAt: new Date() })
      .where(eq(tenants.clerkOrgId, org.id))
      .returning();
    return { tenant: updated, created: false };
  }
  const [inserted] = await tx.insert(tenants).values({ name: org.name, slug, clerkOrgId: org.id }).returning();
  await startTrial(tx, inserted.id, actorUserId);
  return { tenant: inserted, created: true };
}

/** Inserts the membership row, or updates the stored role of one that exists. */
export async function upsertMembership(tx: typeof db, tenantId: string, userId: string, role: MembershipRole): Promise<void> {
  const [existing] = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId)))
    .limit(1);
  if (existing) {
    await tx.update(memberships).set({ role }).where(eq(memberships.id, existing.id));
  } else {
    await tx.insert(memberships).values({ tenantId, userId, role });
  }
}

export async function removeMembership(tx: typeof db, tenantId: string, userId: string): Promise<void> {
  await tx.delete(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId)));
}

/**
 * Queues the welcome email (the free month, how to add the connector to
 * Claude) for a new firm's owner/admins. `delaySeconds` lets Clerk's
 * membership events land first when the organization was created outside
 * the app. A queue failure is logged, never thrown: the firm is created.
 */
export async function queueWelcomeEmail(
  tenant: { id: string; name: string; trialEndsAt: Date },
  options: { delaySeconds?: number } = {}
): Promise<void> {
  const origin = appOrigin();
  try {
    await enqueueBillingEmail(
      {
        tenantId: tenant.id,
        kind: "welcome",
        dedupeKey: "",
        params: {
          firmName: tenant.name,
          trialEndsAt: tenant.trialEndsAt.toISOString(),
          connectUrl: connectUrl(origin),
          connectorUrl: origin ? `${origin}${MCP_ENDPOINT_PATH}` : null,
          billingUrl: billingUrl(origin),
        },
      },
      { startAfterSeconds: options.delaySeconds }
    );
  } catch (err) {
    console.error(`[billing] the welcome email for tenant ${tenant.id} could not be queued: ${describeErrorForLog(err)}`);
  }
}
