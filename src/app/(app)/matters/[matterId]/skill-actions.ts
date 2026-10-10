"use server";

import { revalidatePath } from "next/cache";
import { EDITOR_ROLES, ForbiddenRoleError, getCurrentTenant, requireRole } from "@/lib/tenant";
import { enqueueSkillRun, retrySkillRun, SkillRunRequestError } from "@/services/skill-runner/run";
import { getSkillModule, isSupportedSkillName } from "@/services/skill-runner/skills";

const MAX_ATTORNEY_NOTE_CHARS = 20_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function triggerSkillRunAction(matterId: string, skillName: string, attorneyNote?: string) {
  // Server Action arguments come straight from the browser; validate them
  // against the registry instead of trusting the client's types.
  if (!isSupportedSkillName(skillName)) {
    throw new Error(`Unknown skill "${skillName}"`);
  }
  // Only skills that ask for a case note get one; anything else is dropped.
  const note = getSkillModule(skillName).needsNote ? attorneyNote?.trim() || undefined : undefined;
  if (note && note.length > MAX_ATTORNEY_NOTE_CHARS) {
    throw new Error(`Case note is too long (${note.length} characters; limit ${MAX_ATTORNEY_NOTE_CHARS}).`);
  }

  const { tenant, membership, userId } = await getCurrentTenant();
  requireRole(membership, EDITOR_ROLES, "run skills");
  try {
    await enqueueSkillRun({ tenantId: tenant.id, matterId, skillName, requestedBy: userId, attorneyNote: note });
  } finally {
    // Revalidate even on failure to enqueue: a failed row still belongs in the list.
    revalidatePath(`/matters/${matterId}`);
  }
}

/**
 * The Retry button on a failed run: queues a new run of the same skill with
 * the same case note (see retrySkillRun). Expected refusals (the run is not
 * failed, a retry is already in progress, the user's role may not run
 * skills) come back as { ok: false, error } rather than as a thrown error;
 * anything else still throws.
 */
export async function retrySkillRunAction(skillRunId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  // Arrives from the browser: check the shape before it reaches a uuid column.
  if (typeof skillRunId !== "string" || !UUID_RE.test(skillRunId)) {
    return { ok: false, error: "Invalid run id." };
  }
  const { tenant, membership, userId } = await getCurrentTenant();
  try {
    requireRole(membership, EDITOR_ROLES, "retry skill runs");
    const { matterId } = await retrySkillRun({ tenantId: tenant.id, skillRunId, requestedBy: userId });
    revalidatePath(`/matters/${matterId}`);
    return { ok: true };
  } catch (err) {
    if (err instanceof SkillRunRequestError || err instanceof ForbiddenRoleError) return { ok: false, error: err.message };
    throw err;
  }
}
