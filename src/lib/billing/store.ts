import "server-only";
import { count, eq } from "drizzle-orm";
import type { db } from "@/db/client";
import { memberships, tenantBilling } from "@/db/schema";
import { AUDIT_ACTIONS, recordAuditEvent } from "@/lib/audit/service";
import { DAY_MS, trialDays } from "./config";
import { computeEntitlement, type Entitlement } from "./entitlement";

// Reads and writes of tenant_billing (migration 0014) inside a caller's
// transaction: a withTenantContext transaction for that tenant in the app,
// a service-context one in the webhooks and the daily job, a PGlite one in
// the check script.

export type BillingRow = typeof tenantBilling.$inferSelect;

export async function readTenantBilling(tx: typeof db, tenantId: string): Promise<BillingRow | null> {
  const [row] = await tx.select().from(tenantBilling).where(eq(tenantBilling.tenantId, tenantId)).limit(1);
  return row ?? null;
}

/**
 * Starts the firm's free month: inserts the row with trial_ends_at = now +
 * TRIAL_DAYS and records billing.trial_started, both only if no row exists
 * yet (the org-sync webhook and the create-firm action can both get here
 * for the same new tenant). Returns the row either way.
 */
export async function startTrial(tx: typeof db, tenantId: string, actorUserId: string, now = new Date()): Promise<BillingRow> {
  const trialEndsAt = new Date(now.getTime() + trialDays() * DAY_MS);
  const [inserted] = await tx
    .insert(tenantBilling)
    .values({ tenantId, trialEndsAt, createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: tenantBilling.tenantId })
    .returning();
  if (!inserted) return (await readTenantBilling(tx, tenantId))!;
  await recordAuditEvent(tx, {
    tenantId,
    actorUserId,
    action: AUDIT_ACTIONS.billingTrialStarted,
    resourceType: "billing",
    resourceId: tenantId,
    after: { trialEndsAt: trialEndsAt.toISOString() },
  });
  return inserted;
}

/**
 * The row, created with a free month from now if it is somehow missing
 * (every tenant gets one at creation, and the migration backfilled the
 * rest; this is the fallback that keeps a firm from being locked by a
 * missing row).
 */
export async function ensureTenantBilling(tx: typeof db, tenantId: string, now = new Date()): Promise<BillingRow> {
  const existing = await readTenantBilling(tx, tenantId);
  if (existing) return existing;
  console.warn(`[billing] tenant ${tenantId} had no billing row; starting its free month now`);
  return startTrial(tx, tenantId, "system:billing", now);
}

/** How many members the firm has (every role): the seats it is billed for. */
export async function countMembers(tx: typeof db, tenantId: string): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(memberships).where(eq(memberships.tenantId, tenantId));
  return Number(row?.n ?? 0);
}

/**
 * Keeps locked_at in step with the entitlement the row now yields: sets it
 * (and records billing.locked with the reason) when the firm has just
 * become locked, clears it (billing.unlocked) when it is no longer. Returns
 * the row as it is now and its entitlement.
 */
export async function reconcileLock(
  tx: typeof db,
  row: BillingRow,
  actorUserId: string,
  now = new Date()
): Promise<{ row: BillingRow; entitlement: Entitlement }> {
  const entitlement = computeEntitlement(row, now);
  const locked = entitlement.state === "locked";
  if (locked === (row.lockedAt !== null)) return { row, entitlement };
  const [updated] = await tx
    .update(tenantBilling)
    .set({ lockedAt: locked ? now : null, updatedAt: now })
    .where(eq(tenantBilling.tenantId, row.tenantId))
    .returning();
  await recordAuditEvent(tx, {
    tenantId: row.tenantId,
    actorUserId,
    action: locked ? AUDIT_ACTIONS.billingLocked : AUDIT_ACTIONS.billingUnlocked,
    resourceType: "billing",
    resourceId: row.tenantId,
    after: { reason: entitlement.reason, subscriptionStatus: row.subscriptionStatus },
  });
  return { row: updated, entitlement: computeEntitlement(updated, now) };
}
