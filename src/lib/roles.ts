import type { membershipRoleEnum } from "@/db/schema";

// The membership roles and what each may do. Kept apart from
// src/lib/tenant.ts (which reads the Clerk session) so the worker can check
// a run's recorded role without importing Clerk's Next.js server module.

export type MembershipRole = (typeof membershipRoleEnum.enumValues)[number];

/**
 * Roles that may change a firm's data: create matters, clients and parties,
 * upload and rescan documents, queue and retry skill runs (which spend API
 * budget and write generated documents onto matters), and draft the
 * practice profile. read_only, which any unrecognized Clerk role (including
 * the default org:member) maps to, may only read: open pages and download
 * documents.
 */
export const EDITOR_ROLES: readonly MembershipRole[] = ["owner_admin", "attorney", "paralegal"];

/**
 * Roles that may confirm a practice profile version. The confirmed profile
 * becomes part of the system prompt of every later skill run for the firm,
 * so this is limited to the firm's lawyers and administrators.
 */
export const PROFILE_CONFIRM_ROLES: readonly MembershipRole[] = ["owner_admin", "attorney"];

/**
 * Roles that may edit the firm identity: letterhead details, the attorney
 * roster and its signature images (and see a signature's preview). What is
 * stored there goes onto every document the app generates for the firm, under
 * an attorney's name and signature, so it is limited like profile confirmation.
 * The same roles are the only ones whose skill runs embed a stored signature
 * image in a generated document (src/services/skill-runner/tools/shared/signer.ts).
 */
export const FIRM_IDENTITY_EDIT_ROLES: readonly MembershipRole[] = ["owner_admin", "attorney"];

/**
 * Roles that may change the firm's connector switches (src/lib/connector/settings.ts).
 * Turning the case-work tools on sends client data into members' Claude or
 * ChatGPT conversations under those providers' terms, so only an
 * owner/admin may decide it, after acknowledging the disclosure.
 */
export const CONNECTOR_SETTINGS_ROLES: readonly MembershipRole[] = ["owner_admin"];

/**
 * Roles that may subscribe the firm and manage its billing (src/lib/billing/):
 * start Stripe Checkout and open the Customer Portal. Paying for the firm's
 * seats is the owner/admin's decision; every member sees the Billing page's
 * state and is told to ask the owner.
 */
export const BILLING_ROLES: readonly MembershipRole[] = ["owner_admin"];

const MEMBERSHIP_ROLES: readonly MembershipRole[] = ["owner_admin", "attorney", "paralegal", "read_only"];

export function isMembershipRole(value: unknown): value is MembershipRole {
  return typeof value === "string" && (MEMBERSHIP_ROLES as readonly string[]).includes(value);
}

/**
 * Maps a Clerk organization role key to the app's role. Configure these exact
 * custom roles in the Clerk dashboard (Organizations > Roles):
 * org:owner_admin, org:attorney, org:paralegal, org:read_only. Any other role
 * (including Clerk's default org:member), or none, is the least-privileged
 * role rather than a guess upward.
 */
export function mapClerkRole(clerkRole: string | null | undefined): MembershipRole {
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
