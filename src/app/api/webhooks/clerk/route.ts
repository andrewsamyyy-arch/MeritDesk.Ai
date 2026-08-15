import { headers } from "next/headers";
import { Webhook } from "svix";
import { eq } from "drizzle-orm";
import { withServiceContext } from "@/db/client";
import { tenants, memberships, type membershipRoleEnum } from "@/db/schema";

// Maps Clerk organization role keys to our internal role enum. Configure
// these exact custom roles in the Clerk dashboard (Organizations > Roles):
// org:owner_admin, org:attorney, org:paralegal, org:read_only. Any
// unrecognized role (including Clerk's default org:member) falls back to
// the least-privileged role rather than guessing upward.
function mapClerkRole(clerkRole: string): (typeof membershipRoleEnum.enumValues)[number] {
  switch (clerkRole) {
    case "org:owner_admin":
      return "owner_admin";
    case "org:attorney":
      return "attorney";
    case "org:paralegal":
      return "paralegal";
    default:
      return "read_only";
  }
}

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

  await withServiceContext(async (tx) => {
    switch (evt.type) {
      case "organization.created":
      case "organization.updated": {
        const org = evt.data as { id: string; name: string; slug: string };
        const existing = await tx
          .select()
          .from(tenants)
          .where(eq(tenants.clerkOrgId, org.id))
          .limit(1);
        if (existing.length === 0) {
          await tx.insert(tenants).values({
            name: org.name,
            slug: org.slug,
            clerkOrgId: org.id,
          });
        } else {
          await tx
            .update(tenants)
            .set({ name: org.name, slug: org.slug, updatedAt: new Date() })
            .where(eq(tenants.clerkOrgId, org.id));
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

        const existing = await tx
          .select()
          .from(memberships)
          .where(eq(memberships.tenantId, tenant.id))
          .then((rows) => rows.filter((r) => r.userId === clerkUserId));

        if (existing.length === 0) {
          await tx.insert(memberships).values({
            tenantId: tenant.id,
            userId: clerkUserId,
            role,
          });
        } else {
          await tx
            .update(memberships)
            .set({ role })
            .where(eq(memberships.id, existing[0].id));
        }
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

        const existing = await tx
          .select()
          .from(memberships)
          .where(eq(memberships.tenantId, tenant.id))
          .then((rows) => rows.filter((r) => r.userId === clerkUserId));
        for (const row of existing) {
          await tx.delete(memberships).where(eq(memberships.id, row.id));
        }
        break;
      }

      default:
        // Ignore event types we don't act on (user.created, session.*, etc).
        break;
    }
  });

  return new Response("ok", { status: 200 });
}
