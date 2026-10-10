"use server";

import { revalidatePath } from "next/cache";
import { getCurrentTenant } from "@/lib/tenant";
import { enqueueSkillRun } from "@/services/skill-runner/run";
import type { SupportedSkillName } from "@/services/skill-runner/schemas";

export async function triggerSkillRunAction(matterId: string, skillName: SupportedSkillName, attorneyNote?: string) {
  const { tenant, userId } = await getCurrentTenant();
  try {
    await enqueueSkillRun({ tenantId: tenant.id, matterId, skillName, requestedBy: userId, attorneyNote });
  } finally {
    // Revalidate even on failure to enqueue — a failed row still belongs in the list.
    revalidatePath(`/matters/${matterId}`);
  }
}
