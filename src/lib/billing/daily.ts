import "server-only";
import { eq } from "drizzle-orm";
import { withServiceContext, type db } from "@/db/client";
import { tenantBilling, tenants } from "@/db/schema";
import { SYSTEM_ACTORS } from "@/lib/audit/service";
import { sentEmailKeys, sentKey } from "@/lib/email/send-log";
import { describeErrorForLog } from "@/lib/errors/safe-error";
import { enqueueBillingEmail, type BillingEmailJobData } from "@/services/queue/billing-jobs";
import {
  CANCEL_REMINDER_DAYS,
  DAY_MS,
  LAPSED_REMINDER_COUNT,
  LAPSED_REMINDER_INTERVAL_DAYS,
  RENEWAL_NOTICE_DAYS,
  TRIAL_WARNING_DAYS,
  billingUrl,
} from "./config";
import type { Entitlement } from "./entitlement";
import { syncSeats } from "./seats";
import { ensureTenantBilling, reconcileLock, type BillingRow } from "./store";
import { getStripe, isStripeConfigured } from "./stripe";
import { applySubscription } from "./subscription-sync";

// The daily billing job (src/services/queue/billing-worker.ts, once a day):
// for every firm, in service context, it
//
// 1. refreshes a subscribed firm's subscription from Stripe (the webhook
//    is the normal path; this makes good a delivery that never arrived),
// 2. records the lock when a free month or subscription has ended
//    (billing.locked) and the unlock when it is over,
// 3. queues the reminders that are due today: the trial's last week and
//    last day, the trial's end, an upcoming renewal, a scheduled
//    cancellation, and a lapsed subscription (on lock day, then weekly, at
//    most three), each once per tenant and occasion (email_sends), and
// 4. sets the subscription's seats to the member count when they differ.
//
// Which reminders are due is a pure function of the row, the entitlement,
// what was sent and the clock (dueBillingEmails), so the check script
// exercises it directly.

export type DueEmail = Pick<BillingEmailJobData, "kind" | "dedupeKey"> & { sequence?: number };

/**
 * The reminders a firm is due now. Within a kind only the most urgent
 * occasion counts: a firm whose last-day reminder is due gets that one,
 * not the last-week one as well; a lapsed firm 20 days into its lock gets
 * the third reminder, not the earlier ones it missed.
 */
export function dueBillingEmails(input: { row: BillingRow; entitlement: Entitlement; sent: Set<string>; now: Date }): DueEmail[] {
  const { row, entitlement, sent, now } = input;
  const due: DueEmail[] = [];
  const unsent = (kind: DueEmail["kind"], dedupeKey: string): boolean => !sent.has(sentKey(kind, dedupeKey));
  const trialKey = row.trialEndsAt.toISOString();

  if (entitlement.state === "trialing") {
    const msLeft = row.trialEndsAt.getTime() - now.getTime();
    if (msLeft <= DAY_MS) {
      if (unsent("trial_reminder_1d", trialKey)) due.push({ kind: "trial_reminder_1d", dedupeKey: trialKey });
    } else if (msLeft <= TRIAL_WARNING_DAYS * DAY_MS) {
      if (unsent("trial_reminder_7d", trialKey)) due.push({ kind: "trial_reminder_7d", dedupeKey: trialKey });
    }
  }

  if (entitlement.state === "locked" && entitlement.reason === "trial_ended" && unsent("trial_ended", trialKey)) {
    due.push({ kind: "trial_ended", dedupeKey: trialKey });
  }

  const periodEnd = entitlement.subscription?.currentPeriodEnd ?? null;
  if (entitlement.state === "active" && entitlement.subscription && periodEnd) {
    const periodKey = periodEnd.toISOString();
    const msToEnd = periodEnd.getTime() - now.getTime();
    if (entitlement.subscription.cancelAtPeriodEnd) {
      if (msToEnd > 0 && msToEnd <= CANCEL_REMINDER_DAYS * DAY_MS && unsent("cancel_reminder", periodKey)) {
        due.push({ kind: "cancel_reminder", dedupeKey: periodKey });
      }
    } else if (msToEnd > 0 && msToEnd <= RENEWAL_NOTICE_DAYS * DAY_MS && unsent("renewal_upcoming", periodKey)) {
      due.push({ kind: "renewal_upcoming", dedupeKey: periodKey });
    }
  }

  const lapsed = entitlement.state === "locked" && entitlement.reason !== "trial_ended" && row.lockedAt !== null;
  if (lapsed && row.lockedAt) {
    const daysLocked = Math.floor((now.getTime() - row.lockedAt.getTime()) / DAY_MS);
    if (daysLocked >= 0) {
      const sequence = Math.min(LAPSED_REMINDER_COUNT, 1 + Math.floor(daysLocked / LAPSED_REMINDER_INTERVAL_DAYS));
      const key = `${row.lockedAt.toISOString()}#${sequence}`;
      if (unsent("lapsed_reminder", key)) due.push({ kind: "lapsed_reminder", dedupeKey: key, sequence });
    }
  }
  return due;
}

/** The job data for a due reminder: the template's params from the firm's row. */
export function reminderJob(tenantId: string, firmName: string, row: BillingRow, due: DueEmail): BillingEmailJobData {
  const base = { tenantId, kind: due.kind, dedupeKey: due.dedupeKey };
  const links = { billingUrl: billingUrl() };
  switch (due.kind) {
    case "trial_reminder_7d":
    case "trial_reminder_1d":
      return { ...base, kind: due.kind, params: { ...links, firmName, trialEndsAt: row.trialEndsAt.toISOString(), seats: row.seats } };
    case "trial_ended":
      return { ...base, kind: due.kind, params: { ...links, firmName, trialEndsAt: row.trialEndsAt.toISOString() } };
    case "renewal_upcoming":
      return { ...base, kind: due.kind, params: { ...links, firmName, renewsAt: row.currentPeriodEnd!.toISOString(), seats: row.seats } };
    case "cancel_reminder":
      return { ...base, kind: due.kind, params: { ...links, firmName, endsAt: row.currentPeriodEnd!.toISOString() } };
    case "lapsed_reminder":
      return { ...base, kind: due.kind, params: { ...links, firmName, lockedAt: row.lockedAt!.toISOString(), sequence: due.sequence ?? 1 } };
    default:
      throw new Error(`${due.kind} is not a reminder the daily job sends`);
  }
}

export type DailyBillingSummary = { tenants: number; locked: number; emailsQueued: number; seatsChanged: number; errors: number };

type DailyDeps = {
  now?: Date;
  runService?: <T>(fn: (tx: typeof db) => Promise<T>) => Promise<T>;
  enqueueEmail?: (data: BillingEmailJobData) => Promise<unknown>;
  /** Stripe reads and seat updates; null skips them (Stripe not configured, or the check script). */
  stripe?: { refresh: (subscriptionId: string) => Promise<Parameters<typeof applySubscription>[2]>; syncSeats: typeof syncSeats } | null;
};

export async function runBillingDaily(deps: DailyDeps = {}): Promise<DailyBillingSummary> {
  const now = deps.now ?? new Date();
  const runService = deps.runService ?? withServiceContext;
  const enqueueEmail = deps.enqueueEmail ?? ((data: BillingEmailJobData) => enqueueBillingEmail(data));
  const stripe =
    deps.stripe !== undefined
      ? deps.stripe
      : isStripeConfigured()
        ? { refresh: (id: string) => getStripe().subscriptions.retrieve(id), syncSeats }
        : null;
  const actor = SYSTEM_ACTORS.billingDaily;
  const summary: DailyBillingSummary = { tenants: 0, locked: 0, emailsQueued: 0, seatsChanged: 0, errors: 0 };

  const firms = await runService((tx) => tx.select({ id: tenants.id, name: tenants.name }).from(tenants));
  for (const firm of firms) {
    summary.tenants++;
    try {
      // 1. A subscribed firm's subscription, as Stripe has it now.
      const subscriptionId = await runService(async (tx) => (await ensureTenantBilling(tx, firm.id, now)).stripeSubscriptionId);
      if (subscriptionId && stripe) {
        try {
          const subscription = await stripe.refresh(subscriptionId);
          await runService(async (tx) => {
            const [row] = await tx.select().from(tenantBilling).where(eq(tenantBilling.tenantId, firm.id)).limit(1);
            await applySubscription(tx, row, subscription, { source: "daily_refresh", actorUserId: actor, firmName: firm.name, now });
          });
        } catch (err) {
          console.error(`[billing] daily: subscription ${subscriptionId} of tenant ${firm.id} could not be refreshed: ${describeErrorForLog(err)}`);
        }
      }

      // 2 and 3. The lock, and the reminders due.
      const jobs = await runService(async (tx) => {
        const current = await ensureTenantBilling(tx, firm.id, now);
        const { row, entitlement } = await reconcileLock(tx, current, actor, now);
        if (entitlement.state === "locked") summary.locked++;
        const sent = await sentEmailKeys(tx, firm.id);
        return dueBillingEmails({ row, entitlement, sent, now }).map((due) => reminderJob(firm.id, firm.name, row, due));
      });
      for (const job of jobs) {
        await enqueueEmail(job);
        summary.emailsQueued++;
      }

      // 4. Seats.
      if (subscriptionId && stripe) {
        const result = await stripe.syncSeats(firm.id, actor, now);
        if (result.changed) summary.seatsChanged++;
      }
    } catch (err) {
      summary.errors++;
      console.error(`[billing] daily: tenant ${firm.id} could not be processed: ${describeErrorForLog(err)}`);
    }
  }
  return summary;
}
