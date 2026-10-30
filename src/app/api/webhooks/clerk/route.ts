import { headers } from "next/headers";
import { Webhook } from "svix";
import { eq } from "drizzle-orm";
import { withServiceContext } from "@/db/client";
import { tenants } from "@/db/schema";
import { SYSTEM_ACTORS } from "@/lib/audit/service";
import { readTenantBilling } from "@/lib/billing/store";
import { syncSeatsQuietly } from "@/lib/billing/seats";
import { mapClerkRole } from "@/lib/roles";
import { queueWelcomeEmail, removeMembership, upsertMembership, upsertTenantFromOrganization } from "@/lib/tenants/provision";

// Keeps tenants and memberships in step with Clerk. memberships.role is a
// copy for the record: authorization reads the role from the user's Clerk
// session on every request (getCurrentTenant in src/lib/tenant.ts), so a
// delivery that fails, is retried late or arrives out of order cannot leave
// anyone with a role Clerk no longer gives them. What this webhook decides
// is whether a membership row exists at all.
//
// A new organization gets its tenant and its free month here
// (src/lib/tenants/provision.ts) unless the create-firm action already
// wrote them, and its welcome email is queued with a delay so the
// membership events land first. A membership change also sets the firm's
// Stripe seats to its member count when it has a subscription
// (src/lib/billing/seats.ts), after the rows are committed.

type ClerkWebhookEvent = {
  type: string;
  data: Record<string, unknown>;
};

export async function POST(req: Request) {
  const webhookSecret = process.env.CLERK_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error("CLERK_WEBHOOK_SECRET is not set");
    return new Response("Server misconfigured", { status: 500 });
  }

  const headerPayload = await headers();
  const svixId = headerPayload.get("svix-id");
  const svixTimestamp = headerPayload.get("svix-timestamp");
  const svixSignature = headerPayload.get("svix-signature");
  if (!svixId || !svixTimestamp || !svixSignature) {
    return new Response("Missing svix headers", { status: 400 });
  }

  const rawBody = await req.text();
  const wh = new Webhook(webhookSecret);
  let evt: ClerkWebhookEvent;
  try {
    evt = wh.verify(rawBody, {
      "svix-id": svixId,
      "svix-timestamp": svixTimestamp,
      "svix-signature": svixSignature,
    }) as ClerkWebhookEvent;
  } catch (err) {
    console.error("Clerk webhook signature verification failed", err);
    return new Response("Invalid signature", { status: 400 });
  }

  // What to do once the transaction has committed: the welcome email for a
  // tenant created here, and the seat sync for a membership change.
  let welcome: { id: string; name: string; trialEndsAt: Date } | null = null;
  let seatsTenantId: string | null = null;

  await withServiceContext(async (tx) => {
    switch (evt.type) {
      case "organization.created":
      case "organization.updated": {
        const org = evt.data as { id: string; name: string; slug: string | null };
        const { tenant, created } = await upsertTenantFromOrganization(tx, { id: org.id, name: org.name, slug: org.slug }, SYSTEM_ACTORS.orgSync);
        if (created) {
          const billing = await readTenantBilling(tx, tenant.id);
          welcome = { id: tenant.id, name: tenant.name, trialEndsAt: billing?.trialEndsAt ?? new Date() };
        }
        break;
      }

      case "organizationMembership.created":
      case "organizationMembership.updated": {
        const membershipData = evt.data as {
          organization: { id: string };
          public_user_data: { user_id: string };
          role: string;
        };
        const orgId = membershipData.organization.id;
        const clerkUserId = membershipData.public_user_data.user_id;
        const role = mapClerkRole(membershipData.role);

        const tenantRows = await tx.select().from(tenants).where(eq(tenants.clerkOrgId, orgId)).limit(1);
        const tenant = tenantRows[0];
        if (!tenant) {
          console.error(`organizationMembership event for unknown org ${orgId}; ignoring`);
          break;
        }
        await upsertMembership(tx, tenant.id, clerkUserId, role);
        seatsTenantId = tenant.id;
        break;
      }

      case "organizationMembership.deleted": {
        const membershipData = evt.data as {
          organization: { id: string };
          public_user_data: { user_id: string };
        };
        const orgId = membershipData.organization.id;
        const clerkUserId = membershipData.public_user_data.user_id;

        const tenantRows = await tx.select().from(tenants).where(eq(tenants.clerkOrgId, orgId)).limit(1);
        const tenant = tenantRows[0];
        if (!tenant) break;
        await removeMembership(tx, tenant.id, clerkUserId);
        seatsTenantId = tenant.id;
        break;
      }

      default:
        // Ignore event types we don't act on (user.created, session.*, etc).
        break;
    }
  });

  if (welcome) await queueWelcomeEmail(welcome, { delaySeconds: 60 });
  if (seatsTenantId) await syncSeatsQuietly(seatsTenantId, SYSTEM_ACTORS.orgSync);

  return new Response("ok", { status: 200 });
}
