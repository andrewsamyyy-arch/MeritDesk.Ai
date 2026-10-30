import "server-only";
import { eq } from "drizzle-orm";
import { withTenantContext } from "@/db/client";
import { tenantBilling } from "@/db/schema";
import { AUDIT_ACTIONS, recordAuditEvent } from "@/lib/audit/service";
import { describeErrorForLog } from "@/lib/errors/safe-error";
import { DAY_MS, SEAT_PRICE_CENTS } from "./config";
import { computeEntitlement, type Entitlement } from "./entitlement";
import { countMembers, ensureTenantBilling } from "./store";
import { getStripe, isStripeConfigured, stripePriceId } from "./stripe";

// The Billing page's reads and the two things an owner/admin does there
// (README "Trial, billing and emails"): subscribe through Stripe Checkout,
// and manage the subscription (cards, invoices, cancellation) in Stripe's
// Customer Portal. Payment never happens inside Claude: the connector only
// points here. Every change Stripe makes comes back through the webhook.

/** A refusal the owner/admin can act on; the action returns its message instead of throwing it. */
export class BillingRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BillingRequestError";
  }
}

/** Stripe needs a Checkout trial end at least 48 hours out; an hour's margin covers clock drift. */
const CHECKOUT_TRIAL_MIN_MS = 49 * 60 * 60 * 1000;

const LIVE_STATUSES = new Set<string>(["active", "trialing", "past_due"]);

export type BillingOverview = {
  entitlement: Entitlement;
  /** The firm's members now: what a subscription bills for. */
  memberCount: number;
  seatPriceCents: number;
  monthlyCents: number;
  stripeConfigured: boolean;
  /** A Stripe customer exists, so the Customer Portal can open. */
  hasCustomer: boolean;
  /** No live subscription: Subscribe is the thing to do. */
  canSubscribe: boolean;
};

export async function getBillingOverview(tenantId: string): Promise<BillingOverview> {
  const now = new Date();
  return withTenantContext(tenantId, async (tx) => {
    const row = await ensureTenantBilling(tx, tenantId, now);
    const memberCount = Math.max(1, await countMembers(tx, tenantId));
    const entitlement = computeEntitlement(row, now);
    const live = row.subscriptionStatus !== null && LIVE_STATUSES.has(row.subscriptionStatus);
    return {
      entitlement,
      memberCount,
      seatPriceCents: SEAT_PRICE_CENTS,
      monthlyCents: SEAT_PRICE_CENTS * memberCount,
      stripeConfigured: isStripeConfigured(),
      hasCustomer: row.stripeCustomerId !== null,
      canSubscribe: !live,
    };
  });
}

/**
 * Starts Stripe Checkout for the firm: a subscription to the per-user Price
 * with one seat per member, on a Stripe customer created for the tenant the
 * first time and reused after. While the free month still has more than
 * two days to run, the subscription's trial ends when the free month does,
 * so the first charge is then; closer to the end (Stripe needs a trial end
 * at least 48 hours out) the card is charged at once. Returns the hosted
 * page's URL; the webhook records the result.
 */
export async function startCheckout(params: {
  tenantId: string;
  tenantName: string;
  actorUserId: string;
  /** The app's origin for Stripe's return links (https://app.example.com). */
  origin: string;
}): Promise<{ url: string }> {
  if (!isStripeConfigured()) {
    throw new BillingRequestError("Billing is not configured on this server yet. Ask the platform's operator.");
  }
  const stripe = getStripe();
  const now = new Date();

  // The row is locked while a missing customer is created, so two owner/admins
  // subscribing at once share one Stripe customer.
  const { customerId, seats, trialEndsAt, status } = await withTenantContext(params.tenantId, async (tx) => {
    await ensureTenantBilling(tx, params.tenantId, now);
    const [row] = await tx.select().from(tenantBilling).where(eq(tenantBilling.tenantId, params.tenantId)).limit(1).for("update");
    if (row.subscriptionStatus && LIVE_STATUSES.has(row.subscriptionStatus)) {
      throw new BillingRequestError("The firm already has a subscription. Use Manage billing to change it.");
    }
    let customerId = row.stripeCustomerId;
    if (!customerId) {
      const customer = await stripe.customers.create({ name: params.tenantName, metadata: { tenant_id: params.tenantId } });
      customerId = customer.id;
      await tx.update(tenantBilling).set({ stripeCustomerId: customerId, updatedAt: now }).where(eq(tenantBilling.tenantId, params.tenantId));
    }
    const seats = Math.max(1, await countMembers(tx, params.tenantId));
    return { customerId, seats, trialEndsAt: row.trialEndsAt, status: row.subscriptionStatus };
  });

  const deferFirstCharge = trialEndsAt.getTime() - now.getTime() > CHECKOUT_TRIAL_MIN_MS;
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: customerId,
    client_reference_id: params.tenantId,
    line_items: [{ price: stripePriceId(), quantity: seats }],
    success_url: `${params.origin}/billing?checkout=success`,
    cancel_url: `${params.origin}/billing?checkout=canceled`,
    metadata: { tenant_id: params.tenantId },
    subscription_data: {
      metadata: { tenant_id: params.tenantId },
      ...(deferFirstCharge ? { trial_end: Math.floor(trialEndsAt.getTime() / 1000) } : {}),
    },
    // A card is taken even when the first charge is deferred to the free month's end.
    payment_method_collection: "always",
  });
  if (!session.url) throw new Error("Stripe returned a Checkout Session without a URL");

  await withTenantContext(params.tenantId, (tx) =>
    recordAuditEvent(tx, {
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      action: AUDIT_ACTIONS.billingCheckoutStarted,
      resourceType: "billing",
      resourceId: session.id,
      after: {
        seats,
        firstChargeDeferredTo: deferFirstCharge ? trialEndsAt.toISOString() : null,
        previousSubscriptionStatus: status,
      },
    })
  );
  return { url: session.url };
}

/** Opens Stripe's Customer Portal for the firm's customer (cards, invoices, cancellation); returns its URL. */
export async function openBillingPortal(params: { tenantId: string; actorUserId: string; origin: string }): Promise<{ url: string }> {
  if (!isStripeConfigured()) {
    throw new BillingRequestError("Billing is not configured on this server yet. Ask the platform's operator.");
  }
  const customerId = await withTenantContext(params.tenantId, async (tx) => (await ensureTenantBilling(tx, params.tenantId)).stripeCustomerId);
  if (!customerId) {
    throw new BillingRequestError("The firm has no billing account yet. Subscribe first; the portal then shows the card and invoices.");
  }
  let url: string;
  try {
    const session = await getStripe().billingPortal.sessions.create({ customer: customerId, return_url: `${params.origin}/billing` });
    url = session.url;
  } catch (err) {
    // The usual cause: the portal is not activated in the Stripe dashboard (DEPLOY.md).
    console.error(`[billing] the Customer Portal session could not be created: ${describeErrorForLog(err)}`);
    throw new BillingRequestError("Stripe's billing portal could not be opened. If this keeps happening, the platform's operator has to activate the Customer Portal in Stripe.");
  }
  await withTenantContext(params.tenantId, (tx) =>
    recordAuditEvent(tx, {
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      action: AUDIT_ACTIONS.billingPortalOpened,
      resourceType: "billing",
      resourceId: params.tenantId,
    })
  );
  return { url };
}

/** Whether a date is within the trial's last days, for the banner (shared with the daily job's reminders). */
export function withinDays(date: Date, now: Date, days: number): boolean {
  const ms = date.getTime() - now.getTime();
  return ms > 0 && ms <= days * DAY_MS;
}
