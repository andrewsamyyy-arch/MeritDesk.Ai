import "server-only";
import { eq } from "drizzle-orm";
import { withServiceContext } from "@/db/client";
import { tenantBilling } from "@/db/schema";
import { AUDIT_ACTIONS, recordAuditEvent } from "@/lib/audit/service";
import { describeErrorForLog } from "@/lib/errors/safe-error";
import { countMembers, ensureTenantBilling } from "./store";
import { getStripe, isStripeConfigured } from "./stripe";

// Seats follow members. The Clerk org-sync webhook calls syncSeats after
// every membership change, and the daily job calls it for every subscribed
// firm, so a missed webhook delivery is made good within a day. While a
// subscription is live, its one item's quantity is set to the member count
// (Stripe prorates the difference on the next invoice, its default); the
// stored seats are updated with it.

const LIVE_STATUSES = new Set<string>(["active", "trialing", "past_due"]);

export type SeatSyncResult = { seats: number; changed: boolean; reason: "synced" | "no_subscription" | "stripe_not_configured" };

/**
 * Sets the subscription's quantity to the firm's member count when they
 * differ. Service context: the Clerk webhook has no tenant session. Throws
 * when Stripe refuses; callers log and move on (the next change or the
 * daily job tries again).
 */
export async function syncSeats(tenantId: string, actorUserId: string, now = new Date()): Promise<SeatSyncResult> {
  return withServiceContext(async (tx) => {
    const row = await ensureTenantBilling(tx, tenantId, now);
    const seats = Math.max(1, await countMembers(tx, tenantId));
    if (!row.stripeSubscriptionId || !row.stripeSubscriptionItemId || !row.subscriptionStatus || !LIVE_STATUSES.has(row.subscriptionStatus)) {
      return { seats, changed: false, reason: "no_subscription" };
    }
    if (row.seats === seats) return { seats, changed: false, reason: "synced" };
    if (!isStripeConfigured()) {
      console.warn(`[billing] tenant ${tenantId} has ${seats} member(s) but ${row.seats} seat(s); STRIPE_SECRET_KEY is not set, so Stripe was not updated`);
      return { seats, changed: false, reason: "stripe_not_configured" };
    }
    await getStripe().subscriptions.update(row.stripeSubscriptionId, {
      items: [{ id: row.stripeSubscriptionItemId, quantity: seats }],
      proration_behavior: "create_prorations",
    });
    await tx.update(tenantBilling).set({ seats, updatedAt: now }).where(eq(tenantBilling.tenantId, tenantId));
    await recordAuditEvent(tx, {
      tenantId,
      actorUserId,
      action: AUDIT_ACTIONS.billingSubscriptionUpdated,
      resourceType: "billing",
      resourceId: row.stripeSubscriptionId,
      before: { seats: row.seats },
      after: { seats, event: "seats_synced" },
    });
    return { seats, changed: true, reason: "synced" };
  });
}

/** syncSeats for callers that must not fail on a Stripe error (the Clerk webhook): logs instead. */
export async function syncSeatsQuietly(tenantId: string, actorUserId: string): Promise<void> {
  try {
    const result = await syncSeats(tenantId, actorUserId);
    if (result.changed) console.log(`[billing] tenant ${tenantId}: subscription set to ${result.seats} seat(s)`);
  } catch (err) {
    console.error(`[billing] seats for tenant ${tenantId} could not be synced with Stripe: ${describeErrorForLog(err)}`);
  }
}
