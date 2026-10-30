import "server-only";
import { createClerkClient } from "@clerk/nextjs/server";
import { describeErrorForLog } from "@/lib/errors/safe-error";

// Who a firm's emails go to: its owner/admin members, with their primary
// email address read from Clerk at send time (users.getUser) and never
// stored beyond the count in email_sends. createClerkClient rather than
// clerkClient(): the worker sends these outside any Next.js request, so it
// needs CLERK_SECRET_KEY like the web app (DEPLOY.md step 6).

const OWNER_ADMIN_ROLE = "org:owner_admin";
const MAX_RECIPIENTS = 20;

function backendClient() {
  const secretKey = process.env.CLERK_SECRET_KEY?.trim();
  if (!secretKey) throw new Error("CLERK_SECRET_KEY is not set (the worker needs it to find a firm's owner/admin addresses)");
  return createClerkClient({ secretKey });
}

/**
 * The primary email address of every owner/admin of the Clerk organization,
 * deduplicated and in membership order; empty when the organization has no
 * owner/admin with a verified address (then nothing is sent and the caller
 * logs it).
 */
export async function ownerAdminEmails(clerkOrgId: string): Promise<string[]> {
  const client = backendClient();
  const memberships = await client.organizations.getOrganizationMembershipList({
    organizationId: clerkOrgId,
    role: [OWNER_ADMIN_ROLE],
    limit: MAX_RECIPIENTS,
  });
  const addresses: string[] = [];
  for (const membership of memberships.data) {
    const userId = membership.publicUserData?.userId;
    if (!userId) continue;
    try {
      const user = await client.users.getUser(userId);
      const primary = user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId) ?? user.emailAddresses[0];
      const address = primary?.emailAddress?.trim();
      if (address && !addresses.includes(address)) addresses.push(address);
    } catch (err) {
      console.error(`[email] could not read a member's address from Clerk: ${describeErrorForLog(err)}`);
    }
  }
  return addresses;
}
