"use server";

import { revalidatePath } from "next/cache";
import { getCurrentTenant } from "@/lib/tenant";
import { practiceProfileSchema, type PracticeProfile } from "@/lib/practice-profile/schema";
import {
  startOrGetDraft,
  saveDraft as saveDraftService,
  proposeDraft as proposeDraftService,
  confirmVersion as confirmVersionService,
} from "@/lib/practice-profile/service";

export async function startOrGetDraftAction() {
  const { tenant, userId } = await getCurrentTenant();
  return startOrGetDraft(tenant.id, userId);
}

export async function saveDraftAction(draftId: string, profile: PracticeProfile) {
  const { tenant } = await getCurrentTenant();
  const parsed = practiceProfileSchema.parse(profile);
  const row = await saveDraftService(tenant.id, draftId, parsed);
  revalidatePath("/practice-profile");
  return row;
}

export async function proposeDraftAction(draftId: string) {
  const { tenant, userId } = await getCurrentTenant();
  const row = await proposeDraftService(tenant.id, draftId, userId);
  revalidatePath("/practice-profile");
  return row;
}

export async function confirmVersionAction(versionId: string) {
  const { tenant, userId } = await getCurrentTenant();
  const row = await confirmVersionService(tenant.id, versionId, userId);
  revalidatePath("/practice-profile");
  return row;
}
