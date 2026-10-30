import "server-only";
import { and, eq } from "drizzle-orm";
import type { db } from "@/db/client";
import { emailSends } from "@/db/schema";
import type { EmailKind } from "./templates";

// email_sends (migration 0014): one row per tenant, kind and dedupe key,
// written after a send succeeded. The unique index is what makes a reminder
// go out once even if two senders race; a failed send writes nothing, so
// the next attempt (pg-boss's retry, or tomorrow's daily job) sends it.

export type SentEmailKey = { tenantId: string; kind: EmailKind; dedupeKey: string };

export async function wasEmailSent(tx: typeof db, key: SentEmailKey): Promise<boolean> {
  const [row] = await tx
    .select({ id: emailSends.id })
    .from(emailSends)
    .where(and(eq(emailSends.tenantId, key.tenantId), eq(emailSends.kind, key.kind), eq(emailSends.dedupeKey, key.dedupeKey)))
    .limit(1);
  return Boolean(row);
}

/** The dedupe keys already sent for a tenant, as "<kind>\n<key>" strings (the daily job's selection reads them). */
export async function sentEmailKeys(tx: typeof db, tenantId: string): Promise<Set<string>> {
  const rows = await tx
    .select({ kind: emailSends.kind, dedupeKey: emailSends.dedupeKey })
    .from(emailSends)
    .where(eq(emailSends.tenantId, tenantId));
  return new Set(rows.map((r) => sentKey(r.kind as EmailKind, r.dedupeKey)));
}

export function sentKey(kind: EmailKind, dedupeKey: string): string {
  return `${kind}\n${dedupeKey}`;
}

/** Records a send; returns false when a row for the key already existed (a concurrent sender won). */
export async function recordEmailSent(
  tx: typeof db,
  key: SentEmailKey,
  details: { recipientCount: number; providerMessageId: string | null }
): Promise<boolean> {
  const inserted = await tx
    .insert(emailSends)
    .values({
      tenantId: key.tenantId,
      kind: key.kind,
      dedupeKey: key.dedupeKey,
      recipientCount: details.recipientCount,
      providerMessageId: details.providerMessageId,
    })
    .onConflictDoNothing({ target: [emailSends.tenantId, emailSends.kind, emailSends.dedupeKey] })
    .returning({ id: emailSends.id });
  return inserted.length > 0;
}
