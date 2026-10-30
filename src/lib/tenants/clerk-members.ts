import "server-only";
import { createClerkClient } from "@clerk/backend";
import { mapClerkRole, type MembershipRole } from "@/lib/roles";

// An organization's members as Clerk has them, for the daily job's
// reconciliation of membership rows (src/lib/billing/daily.ts). Read with
// the Backend API (@clerk/backend, which loads in the worker; see
// src/lib/email/recipients.ts) outside any Next.js request, so it needs
// CLERK_SECRET_KEY like the email recipients.

export type ClerkMember = { userId: string; role: MembershipRole };

const PAGE_SIZE = 100;
const MAX_MEMBERS = 2000;

/**
 * Every member of the organization with the app's role for their Clerk
 * role, or null when the list could not be read whole (an error, or more
 * members than MAX_MEMBERS): the caller then leaves the rows alone rather
 * than removing members it did not see.
 */
export async function listOrganizationMembers(clerkOrgId: string): Promise<ClerkMember[] | null> {
  const secretKey = process.env.CLERK_SECRET_KEY?.trim();
  if (!secretKey) return null;
  const client = createClerkClient({ secretKey });
  const members: ClerkMember[] = [];
  let offset = 0;
  for (;;) {
    const page = await client.organizations.getOrganizationMembershipList({ organizationId: clerkOrgId, limit: PAGE_SIZE, offset });
    for (const membership of page.data) {
      const userId = membership.publicUserData?.userId;
      if (userId) members.push({ userId, role: mapClerkRole(membership.role) });
    }
    offset += page.data.length;
    if (page.data.length < PAGE_SIZE || offset >= page.totalCount) break;
    if (offset >= MAX_MEMBERS) return null;
  }
  return members;
}
