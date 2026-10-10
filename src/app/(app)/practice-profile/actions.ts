"use server";

import { revalidatePath } from "next/cache";
import { EDITOR_ROLES, PROFILE_CONFIRM_ROLES, getCurrentTenant, requireRole } from "@/lib/tenant";
import { practiceProfileSchema, type PracticeProfile } from "@/lib/practice-profile/schema";
import {
  startOrGetDraft,
  saveDraft as saveDraftService,
  proposeDraft as proposeDraftService,
  confirmVersion as confirmVersionService,
} from "@/lib/practice-profile/service";

export async function startOrGetDraftAction() {
  const { tenant, membership, userId } = await getCurrentTenant();
  requireRole(membership, EDITOR_ROLES, "edit the practice profile");
  return startOrGetDraft(tenant.id, userId);
}

export async function saveDraftAction(draftId: string, profile: PracticeProfile) {
  const { tenant, membership } = await getCurrentTenant();
  requireRole(membership, EDITOR_ROLES, "edit the practice profile");
  const parsed = practiceProfileSchema.parse(profile);
  const row = await saveDraftService(tenant.id, draftId, parsed);
  revalidatePath("/practice-profile");
  return row;
}

export async function proposeDraftAction(draftId: string) {
  const { tenant, membership, userId } = await getCurrentTenant();
  requireRole(membership, EDITOR_ROLES, "propose a practice profile version");
  const row = await proposeDraftService(tenant.id, draftId, userId);
  revalidatePath("/practice-profile");
  return row;
}

// Confirming makes the version part of the system prompt of every later
// skill run for the firm, so only owners/admins and attorneys may do it.
export async function confirmVersionAction(versionId: string) {
  const { tenant, membership, userId } = await getCurrentTenant();
  requireRole(membership, PROFILE_CONFIRM_ROLES, "confirm a practice profile version");
  const row = await confirmVersionService(tenant.id, versionId, userId);
  revalidatePath("/practice-profile");
  return row;
}
