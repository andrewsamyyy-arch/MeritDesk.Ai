import "server-only";
import type Stripe from "stripe";
import { eq, or } from "drizzle-orm";
import type { db } from "@/db/client";
import { tenantBilling } from "@/db/schema";
import { AUDIT_ACTIONS, recordAuditEvent } from "@/lib/audit/service";
import type { BillingEmailJobData } from "@/services/queue/billing-jobs";
import { billingUrl } from "./config";
import { reconcileLock, type BillingRow } from "./store";

// Copies what the app needs of a Stripe subscription into tenant_billing:
// from the webhook's customer.subscription.* events and the checkout
// session's subscription (src/lib/billing/stripe-webhook.ts), and from the
// daily job's refresh of every subscribed firm (src/lib/billing/daily.ts).
// Every call runs inside the caller's service-context transaction.

/** Stripe statuses under which the firm is paying, or about to: these win over a stored, ended subscription. */
const LIVE_STATUSES = new Set<string>(["active", "trialing", "past_due"]);
/** Statuses with no unpaid invoice outstanding. */
const PAID_UP_STATUSES = new Set<string>(["active", "trialing"]);

function stripeId(value: string | { id: string } | null | undefined): string | null {
  return typeof value === "string" ? value : (value?.id ?? null);
}

/** The tenant a Stripe subscription belongs to: its metadata first, then the customer or subscription id already stored. */
export async function findBillingRowForSubscription(tx: typeof db, subscription: Stripe.Subscription): Promise<BillingRow | null> {
  const tenantId = subscription.metadata?.tenant_id;
  const customerId = stripeId(subscription.customer);
  const [row] = await tx
    .select()
    .from(tenantBilling)
    .where(
      tenantId
        ? eq(tenantBilling.tenantId, tenantId)
        : or(
            eq(tenantBilling.stripeSubscriptionId, subscription.id),
            ...(customerId ? [eq(tenantBilling.stripeCustomerId, customerId)] : [])
          )
    )
    .limit(1);
  return row ?? null;
}

export type SubscriptionSyncResult = {
  row: BillingRow;
  applied: boolean;
  /** Emails the change calls for (queued by the caller once the transaction has committed). */
  emails: BillingEmailJobData[];
};

/**
 * Applies a subscription's current state to the firm's row, records
 * billing.subscription_updated when something changed, and keeps locked_at
 * in step. `source` names the Stripe event (or "daily_refresh") for the
 * audit entry.
 *
 * Events are not delivered in order, so a subscription other than the one
 * stored is applied only while it is live: a canceled subscription's last
 * event cannot overwrite the new one the firm made after it, whichever
 * arrives first.
 */
export async function applySubscription(
  tx: typeof db,
  row: BillingRow,
  subscription: Stripe.Subscription,
  context: { source: string; actorUserId: string; firmName: string; now?: Date }
): Promise<SubscriptionSyncResult> {
  const { source, actorUserId, firmName } = context;
  const now = context.now ?? new Date();
  const status = subscription.status;
  if (row.stripeSubscriptionId && row.stripeSubscriptionId !== subscription.id && !LIVE_STATUSES.has(status)) {
    console.warn(
      `[billing] ignoring ${source} for subscription ${subscription.id} (${status}) of tenant ${row.tenantId}: the firm's subscription is ${row.stripeSubscriptionId}`
    );
    return { row, applied: false, emails: [] };
  }

  const item = subscription.items.data[0];
  const customerId = stripeId(subscription.customer);
  const next = {
    stripeCustomerId: row.stripeCustomerId ?? customerId,
    stripeSubscriptionId: subscription.id,
    stripeSubscriptionItemId: item?.id ?? row.stripeSubscriptionItemId,
    subscriptionStatus: status,
    seats: item?.quantity ?? row.seats,
    currentPeriodEnd: item?.current_period_end ? new Date(item.current_period_end * 1000) : null,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    // A failed payment is made good when Stripe reports the subscription paid up again.
    pastDueSince: status === "past_due" ? (row.pastDueSince ?? now) : PAID_UP_STATUSES.has(status) ? null : row.pastDueSince,
  };
  const unchanged =
    next.stripeCustomerId === row.stripeCustomerId &&
    next.stripeSubscriptionId === row.stripeSubscriptionId &&
    next.stripeSubscriptionItemId === row.stripeSubscriptionItemId &&
    next.subscriptionStatus === row.subscriptionStatus &&
    next.seats === row.seats &&
    (next.currentPeriodEnd?.getTime() ?? null) === (row.currentPeriodEnd?.getTime() ?? null) &&
    next.cancelAtPeriodEnd === row.cancelAtPeriodEnd &&
    (next.pastDueSince?.getTime() ?? null) === (row.pastDueSince?.getTime() ?? null);
  if (unchanged) {
    const { row: reconciled } = await reconcileLock(tx, row, actorUserId, now);
    return { row: reconciled, applied: false, emails: [] };
  }

  const [updated] = await tx
    .update(tenantBilling)
    .set({ ...next, updatedAt: now })
    .where(eq(tenantBilling.tenantId, row.tenantId))
    .returning();
  await recordAuditEvent(tx, {
    tenantId: row.tenantId,
    actorUserId,
    action: AUDIT_ACTIONS.billingSubscriptionUpdated,
    resourceType: "billing",
    resourceId: subscription.id,
    before: snapshot(row),
    after: { ...snapshot(updated), event: source },
  });
  const { row: reconciled } = await reconcileLock(tx, updated, actorUserId, now);

  const emails: BillingEmailJobData[] = [];
  const wasPaying = row.subscriptionStatus !== null && PAID_UP_STATUSES.has(row.subscriptionStatus) && row.stripeSubscriptionId === subscription.id;
  if (PAID_UP_STATUSES.has(status) && !wasPaying) {
    emails.push({
      tenantId: row.tenantId,
      kind: "subscription_confirmed",
      dedupeKey: subscription.id,
      params: {
        firmName,
        seats: reconciled.seats,
        firstChargeAt: status === "trialing" && subscription.trial_end ? new Date(subscription.trial_end * 1000).toISOString() : null,
        billingUrl: billingUrl(),
      },
    });
  }
  return { row: reconciled, applied: true, emails };
}

function snapshot(row: BillingRow) {
  return {
    subscriptionStatus: row.subscriptionStatus,
    seats: row.seats,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
    pastDueSince: row.pastDueSince?.toISOString() ?? null,
  };
}
