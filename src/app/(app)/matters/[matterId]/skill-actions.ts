"use server";

import { revalidatePath } from "next/cache";
import { getCurrentTenant } from "@/lib/tenant";
import { runSkill } from "@/services/skill-runner/run";
import type { SupportedSkillName } from "@/services/skill-runner/schemas";

export async function triggerSkillRunAction(matterId: string, skillName: SupportedSkillName, attorneyNote?: string) {
  const { tenant, userId } = await getCurrentTenant();
  try {
    await runSkill({ tenantId: tenant.id, matterId, skillName, requestedBy: userId, attorneyNote });
  } finally {
    // Revalidate even on failure — a failed run row still belongs in the list.
    revalidatePath(`/matters/${matterId}`);
  }
}
