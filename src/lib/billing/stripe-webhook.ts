import "server-only";
import type Stripe from "stripe";
import { eq, or } from "drizzle-orm";
import { withServiceContext, type db } from "@/db/client";
import { stripeWebhookEvents, tenantBilling, tenants } from "@/db/schema";
import { AUDIT_ACTIONS, SYSTEM_ACTORS, recordAuditEvent } from "@/lib/audit/service";
import { describeErrorForLog } from "@/lib/errors/safe-error";
import { enqueueBillingEmail, type BillingEmailJobData } from "@/services/queue/billing-jobs";
import { DAY_MS, billingUrl, pastDueGraceDays } from "./config";
import { reconcileLock, type BillingRow } from "./store";
import { getStripe, stripeWebhookSecret } from "./stripe";
import { applySubscription, findBillingRowForSubscription } from "./subscription-sync";

// The Stripe webhook (src/app/api/webhooks/stripe/route.ts): the one way
// Stripe's side of billing reaches tenant_billing. In order:
//
// 1. The raw body is verified against the Stripe-Signature header with the
//    endpoint's secret (STRIPE_WEBHOOK_SECRET); anything else is 400.
// 2. The event id is claimed in stripe_webhook_events; an id already there
//    (Stripe redelivers) is answered 200 and not applied again. If applying
//    fails, the claim is released and the answer is 500, so Stripe retries.
// 3. The event is applied in service context (it crosses tenants, like the
//    Clerk webhook), and the emails it calls for are queued once the
//    transaction has committed.
//
// Events handled: checkout.session.completed, customer.subscription.created,
// customer.subscription.updated, customer.subscription.deleted, invoice.paid,
// invoice.payment_failed. Events are not delivered in order; see
// applySubscription for how a stale one is kept from overwriting a newer
// state. Everything the handler needs is injected (StripeWebhookDeps) so
// the check script can run it against PGlite with constructed events.

export type StripeWebhookDeps = {
  /** stripe.webhooks.constructEvent bound to the endpoint secret; throws on a bad signature. */
  constructEvent: (payload: string, signature: string) => Stripe.Event;
  /** The subscription a completed Checkout Session created (its event carries only the id). */
  retrieveSubscription: (id: string) => Promise<Stripe.Subscription>;
  runService: <T>(fn: (tx: typeof db) => Promise<T>) => Promise<T>;
  enqueueEmail: (data: BillingEmailJobData) => Promise<unknown>;
  now?: () => Date;
};

/** The real dependencies, or null while STRIPE_WEBHOOK_SECRET or STRIPE_SECRET_KEY is not set. */
export function defaultStripeWebhookDeps(): StripeWebhookDeps | null {
  const secret = stripeWebhookSecret();
  if (!secret || !process.env.STRIPE_SECRET_KEY?.trim()) return null;
  const stripe = getStripe();
  return {
    constructEvent: (payload, signature) => stripe.webhooks.constructEvent(payload, signature, secret),
    retrieveSubscription: (id) => stripe.subscriptions.retrieve(id),
    runService: withServiceContext,
    enqueueEmail: (data) => enqueueBillingEmail(data),
  };
}

export async function handleStripeWebhook(request: Request, deps: StripeWebhookDeps): Promise<Response> {
  const signature = request.headers.get("stripe-signature");
  if (!signature) return new Response("Missing Stripe-Signature header", { status: 400 });
  const payload = await request.text();

  let event: Stripe.Event;
  try {
    event = deps.constructEvent(payload, signature);
  } catch (err) {
    console.error(`[billing] Stripe webhook signature verification failed: ${describeErrorForLog(err)}`);
    return new Response("Invalid signature", { status: 400 });
  }

  const claimed = await deps.runService(async (tx) => {
    const inserted = await tx
      .insert(stripeWebhookEvents)
      .values({ eventId: event.id, eventType: event.type })
      .onConflictDoNothing({ target: stripeWebhookEvents.eventId })
      .returning({ eventId: stripeWebhookEvents.eventId });
    return inserted.length > 0;
  });
  if (!claimed) return new Response("Already processed", { status: 200 });

  let emails: BillingEmailJobData[];
  try {
    emails = await applyStripeEvent(event, deps);
  } catch (err) {
    console.error(`[billing] Stripe event ${event.id} (${event.type}) could not be applied: ${describeErrorForLog(err)}`);
    await deps.runService((tx) => tx.delete(stripeWebhookEvents).where(eq(stripeWebhookEvents.eventId, event.id))).catch((releaseErr) => {
      console.error(`[billing] the claim on Stripe event ${event.id} could not be released: ${describeErrorForLog(releaseErr)}`);
    });
    return new Response("Event could not be applied", { status: 500 });
  }

  for (const email of emails) {
    try {
      await deps.enqueueEmail(email);
    } catch (err) {
      console.error(`[billing] ${email.kind} email for tenant ${email.tenantId} could not be queued: ${describeErrorForLog(err)}`);
    }
  }
  return new Response("ok", { status: 200 });
}

function stripeId(value: string | { id: string } | null | undefined): string | null {
  return typeof value === "string" ? value : (value?.id ?? null);
}

async function firmName(tx: typeof db, tenantId: string): Promise<string> {
  const [row] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return row?.name ?? "Your firm";
}

/** The firm an invoice belongs to, by its subscription or its customer. */
async function findBillingRowForInvoice(tx: typeof db, invoice: Stripe.Invoice): Promise<BillingRow | null> {
  const subscriptionId = stripeId(invoice.parent?.subscription_details?.subscription);
  const customerId = stripeId(invoice.customer);
  const conditions = [
    ...(subscriptionId ? [eq(tenantBilling.stripeSubscriptionId, subscriptionId)] : []),
    ...(customerId ? [eq(tenantBilling.stripeCustomerId, customerId)] : []),
  ];
  if (conditions.length === 0) return null;
  const [row] = await tx.select().from(tenantBilling).where(or(...conditions)).limit(1);
  return row ?? null;
}

/** Applies one verified event; returns the emails to queue. Exported for the check script. */
export async function applyStripeEvent(event: Stripe.Event, deps: StripeWebhookDeps): Promise<BillingEmailJobData[]> {
  const now = deps.now?.() ?? new Date();
  const actor = SYSTEM_ACTORS.stripeWebhook;

  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      if (session.mode !== "subscription") return [];
      const tenantId = session.metadata?.tenant_id || session.client_reference_id;
      const customerId = stripeId(session.customer);
      const subscriptionId = stripeId(session.subscription);
      if (!tenantId) {
        console.warn(`[billing] checkout.session.completed ${session.id} names no tenant; ignored`);
        return [];
      }
      const subscription = subscriptionId ? await deps.retrieveSubscription(subscriptionId) : null;
      return deps.runService(async (tx) => {
        const [row] = await tx.select().from(tenantBilling).where(eq(tenantBilling.tenantId, tenantId)).limit(1);
        if (!row) {
          console.warn(`[billing] checkout.session.completed ${session.id} is for unknown tenant ${tenantId}; ignored`);
          return [];
        }
        let current = row;
        if (customerId && row.stripeCustomerId !== customerId) {
          [current] = await tx.update(tenantBilling).set({ stripeCustomerId: customerId, updatedAt: now }).where(eq(tenantBilling.tenantId, tenantId)).returning();
        }
        if (!subscription) return [];
        const result = await applySubscription(tx, current, subscription, { source: event.type, actorUserId: actor, firmName: await firmName(tx, tenantId), now });
        return result.emails;
      });
    }

    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const subscription = event.data.object;
      return deps.runService(async (tx) => {
        const row = await findBillingRowForSubscription(tx, subscription);
        if (!row) {
          console.warn(`[billing] ${event.type} for subscription ${subscription.id} matches no firm; ignored`);
          return [];
        }
        const result = await applySubscription(tx, row, subscription, { source: event.type, actorUserId: actor, firmName: await firmName(tx, row.tenantId), now });
        return result.emails;
      });
    }

    case "invoice.paid": {
      const invoice = event.data.object;
      return deps.runService(async (tx) => {
        const row = await findBillingRowForInvoice(tx, invoice);
        if (!row) {
          console.warn(`[billing] invoice.paid ${invoice.id} matches no firm; ignored`);
          return [];
        }
        // Paid up: the grace period ends, and a subscription Stripe had marked past due is active again.
        const status = row.subscriptionStatus === "past_due" || row.subscriptionStatus === "unpaid" ? "active" : row.subscriptionStatus;
        let current = row;
        if (row.pastDueSince !== null || status !== row.subscriptionStatus) {
          [current] = await tx
            .update(tenantBilling)
            .set({ pastDueSince: null, subscriptionStatus: status, updatedAt: now })
            .where(eq(tenantBilling.tenantId, row.tenantId))
            .returning();
          await recordAuditEvent(tx, {
            tenantId: row.tenantId,
            actorUserId: actor,
            action: AUDIT_ACTIONS.billingSubscriptionUpdated,
            resourceType: "billing",
            resourceId: current.stripeSubscriptionId ?? invoice.id,
            before: { subscriptionStatus: row.subscriptionStatus, pastDueSince: row.pastDueSince?.toISOString() ?? null },
            after: { subscriptionStatus: status, pastDueSince: null, event: event.type, invoiceId: invoice.id },
          });
        }
        await reconcileLock(tx, current, actor, now);
        if (invoice.amount_paid <= 0) return [];
        const line = invoice.lines?.data?.[0];
        const periodStart = line?.period?.start ?? invoice.period_start;
        const periodEnd = line?.period?.end ?? invoice.period_end;
        return [
          {
            tenantId: row.tenantId,
            kind: "payment_receipt",
            dedupeKey: invoice.id,
            params: {
              firmName: await firmName(tx, row.tenantId),
              amountCents: invoice.amount_paid,
              currency: invoice.currency,
              periodStart: periodStart ? new Date(periodStart * 1000).toISOString() : null,
              periodEnd: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
              seats: line?.quantity ?? null,
              invoiceNumber: invoice.number ?? null,
              invoiceUrl: invoice.hosted_invoice_url ?? null,
              billingUrl: billingUrl(),
            },
          },
        ];
      });
    }

    case "invoice.payment_failed": {
      const invoice = event.data.object;
      return deps.runService(async (tx) => {
        const row = await findBillingRowForInvoice(tx, invoice);
        if (!row) {
          console.warn(`[billing] invoice.payment_failed ${invoice.id} matches no firm; ignored`);
          return [];
        }
        const pastDueSince = row.pastDueSince ?? now;
        const graceEndsAt = new Date(pastDueSince.getTime() + pastDueGraceDays() * DAY_MS);
        let current = row;
        if (row.pastDueSince === null) {
          [current] = await tx.update(tenantBilling).set({ pastDueSince, updatedAt: now }).where(eq(tenantBilling.tenantId, row.tenantId)).returning();
        }
        await recordAuditEvent(tx, {
          tenantId: row.tenantId,
          actorUserId: actor,
          action: AUDIT_ACTIONS.billingPaymentFailed,
          resourceType: "billing",
          resourceId: current.stripeSubscriptionId ?? invoice.id,
          after: { invoiceId: invoice.id, graceEndsAt: graceEndsAt.toISOString(), attempt: invoice.attempt_count },
        });
        await reconcileLock(tx, current, actor, now);
        return [
          {
            tenantId: row.tenantId,
            kind: "payment_failed",
            dedupeKey: invoice.id,
            params: {
              firmName: await firmName(tx, row.tenantId),
              graceEndsAt: graceEndsAt.toISOString(),
              amountCents: invoice.amount_due ?? null,
              invoiceUrl: invoice.hosted_invoice_url ?? null,
              billingUrl: billingUrl(),
            },
          },
        ];
      });
    }

    default:
      console.log(`[billing] Stripe event ${event.type} is not handled; ignored`);
      return [];
  }
}
