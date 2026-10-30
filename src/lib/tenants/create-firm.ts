import "server-only";
import { clerkClient } from "@clerk/nextjs/server";
import { withServiceContext } from "@/db/client";
import { readTenantBilling } from "@/lib/billing/store";
import { describeErrorForLog } from "@/lib/errors/safe-error";
import { queueWelcomeEmail, upsertMembership, upsertTenantFromOrganization } from "./provision";

// Self-serve firm creation (the form the app shows a signed-in user with no
// firm, src/app/(app)/onboarding/). The organization is created in Clerk
// through its Backend API with the user as creator, the user's role is set
// to org:owner_admin outright (whatever the instance's creator role is),
// and the tenant, its membership and its free month are written here and
// now, so the user lands in a working firm without waiting for the
// org-sync webhook (which then finds the rows). The browser sets the new
// organization active in the session and goes to /connect.

/** A refusal the user can act on; the action returns its message instead of throwing it. */
export class CreateFirmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CreateFirmError";
  }
}

export const FIRM_NAME_MAX_CHARS = 120;
const OWNER_ADMIN_ROLE = "org:owner_admin";

export async function createFirm(params: { name: string; userId: string }): Promise<{ clerkOrgId: string; tenantId: string }> {
  const name = params.name.trim();
  if (name.length < 2) throw new CreateFirmError("Enter the firm's name.");
  if (name.length > FIRM_NAME_MAX_CHARS) throw new CreateFirmError(`The firm's name is limited to ${FIRM_NAME_MAX_CHARS} characters.`);

  const client = await clerkClient();
  let org;
  try {
    org = await client.organizations.createOrganization({ name, createdBy: params.userId });
  } catch (err) {
    console.error(`[tenants] Clerk refused to create the organization: ${describeErrorForLog(err)}`);
    throw new CreateFirmError("The firm could not be created at the sign-in service. Try again; if it keeps failing, ask the platform's operator.");
  }
  try {
    await client.organizations.updateOrganizationMembership({ organizationId: org.id, userId: params.userId, role: OWNER_ADMIN_ROLE });
  } catch (err) {
    // The role must exist in Clerk (README "Clerk"); the creator keeps the instance's creator role until it does.
    console.error(`[tenants] the creator of ${org.id} could not be given ${OWNER_ADMIN_ROLE}: ${describeErrorForLog(err)}`);
  }

  const tenant = await withServiceContext(async (tx) => {
    const { tenant } = await upsertTenantFromOrganization(tx, { id: org.id, name: org.name, slug: org.slug }, params.userId);
    await upsertMembership(tx, tenant.id, params.userId, "owner_admin");
    const billing = await readTenantBilling(tx, tenant.id);
    return { id: tenant.id, name: tenant.name, trialEndsAt: billing?.trialEndsAt ?? new Date() };
  });
  await queueWelcomeEmail(tenant);
  return { clerkOrgId: org.id, tenantId: tenant.id };
}
