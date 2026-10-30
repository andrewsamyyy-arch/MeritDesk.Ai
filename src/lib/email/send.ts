import "server-only";
import { eq } from "drizzle-orm";
import { withServiceContext } from "@/db/client";
import { tenants } from "@/db/schema";
import type { BillingEmailJobData } from "@/services/queue/billing-jobs";
import { ownerAdminEmails } from "./recipients";
import { recordEmailSent, wasEmailSent } from "./send-log";
import { isEmailConfigured, sendEmail } from "./ses";
import { isEmailKind, renderEmail } from "./templates";

// One billing-email job (src/services/queue/billing-worker.ts): sends the
// email once. In order: skip if email_sends already has the key; find the
// tenant's Clerk organization; read its owner/admin addresses; skip (with a
// log line, not a failure) when SES is not configured or nobody can
// receive it; render; send; record. A throw after the send is impossible to
// tell apart from one before it, so recording happens right after SES
// answers, in its own transaction.

export type EmailSendOutcome = "sent" | "already_sent" | "no_recipients" | "email_not_configured" | "tenant_missing";

export async function processBillingEmail(data: BillingEmailJobData): Promise<EmailSendOutcome> {
  if (!isEmailKind(data.kind)) throw new Error(`Unknown email kind "${String(data.kind)}"`);
  const key = { tenantId: data.tenantId, kind: data.kind, dedupeKey: data.dedupeKey };

  const tenant = await withServiceContext(async (tx) => {
    if (await wasEmailSent(tx, key)) return "already_sent" as const;
    const [row] = await tx.select({ clerkOrgId: tenants.clerkOrgId, name: tenants.name }).from(tenants).where(eq(tenants.id, data.tenantId)).limit(1);
    return row ?? null;
  });
  if (tenant === "already_sent") return "already_sent";
  if (!tenant) {
    console.warn(`[email] ${data.kind} for tenant ${data.tenantId} not sent: the tenant no longer exists`);
    return "tenant_missing";
  }
  if (!isEmailConfigured()) {
    console.warn(`[email] ${data.kind} for tenant ${data.tenantId} not sent: SES_FROM_ADDRESS is not set`);
    return "email_not_configured";
  }

  const to = await ownerAdminEmails(tenant.clerkOrgId);
  if (to.length === 0) {
    console.warn(`[email] ${data.kind} for tenant ${data.tenantId} not sent: the firm has no owner/admin with an email address in Clerk`);
    return "no_recipients";
  }

  const rendered = renderEmail(data.kind, data.params as never);
  const { messageId } = await sendEmail({ to, subject: rendered.subject, text: rendered.text, html: rendered.html });
  const recorded = await withServiceContext((tx) => recordEmailSent(tx, key, { recipientCount: to.length, providerMessageId: messageId }));
  if (!recorded) console.warn(`[email] ${data.kind} for tenant ${data.tenantId} was sent twice (a concurrent send recorded it first)`);
  console.log(`[email] sent ${data.kind} to ${to.length} owner/admin(s) of tenant ${data.tenantId}`);
  return "sent";
}
