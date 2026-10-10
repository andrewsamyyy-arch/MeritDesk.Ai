import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { withTenantContext } from "@/db/client";
import { practiceProfileVersions } from "@/db/schema";
import { AUDIT_ACTIONS, recordAuditEvent } from "@/lib/audit/service";
import { practiceProfileSchema, emptyPracticeProfile, type PracticeProfile } from "./schema";
import { renderPracticeProfileMarkdown } from "./render-markdown";
import { diffPracticeProfiles } from "./diff";

export async function getActiveProfileVersion(tenantId: string) {
  return withTenantContext(tenantId, async (tx) => {
    const rows = await tx
      .select()
      .from(practiceProfileVersions)
      .where(and(eq(practiceProfileVersions.tenantId, tenantId), eq(practiceProfileVersions.status, "active")))
      .limit(1);
    return rows[0] ?? null;
  });
}

export async function getDraftVersion(tenantId: string) {
  return withTenantContext(tenantId, async (tx) => {
    const rows = await tx
      .select()
      .from(practiceProfileVersions)
      .where(and(eq(practiceProfileVersions.tenantId, tenantId), eq(practiceProfileVersions.status, "draft")))
      .orderBy(desc(practiceProfileVersions.versionNumber))
      .limit(1);
    return rows[0] ?? null;
  });
}

export async function listProfileVersions(tenantId: string) {
  return withTenantContext(tenantId, async (tx) => {
    return tx
      .select()
      .from(practiceProfileVersions)
      .where(eq(practiceProfileVersions.tenantId, tenantId))
      .orderBy(desc(practiceProfileVersions.versionNumber));
  });
}

/**
 * Creates a fresh draft to edit, seeded from the active version if one
 * exists, or an all-placeholder profile if this is the tenant's first run
 * (the cold-start-interview case).
 */
export async function startOrGetDraft(tenantId: string, userId: string) {
  const existingDraft = await getDraftVersion(tenantId);
  if (existingDraft) return existingDraft;

  const active = await getActiveProfileVersion(tenantId);
  const seedProfile = active ? (active.profileJson as PracticeProfile) : emptyPracticeProfile();

  return withTenantContext(tenantId, async (tx) => {
    const maxVersion = await tx
      .select({ max: sql<number>`coalesce(max(${practiceProfileVersions.versionNumber}), 0)` })
      .from(practiceProfileVersions)
      .where(eq(practiceProfileVersions.tenantId, tenantId));
    const nextVersion = (maxVersion[0]?.max ?? 0) + 1;

    const [row] = await tx
      .insert(practiceProfileVersions)
      .values({
        tenantId,
        versionNumber: nextVersion,
        status: "draft",
        profileJson: seedProfile,
        proposedBy: userId,
      })
      .returning();
    return row;
  });
}

/** Saves in-progress edits to the existing draft without changing its status. */
export async function saveDraft(tenantId: string, draftId: string, profile: PracticeProfile) {
  const parsed = practiceProfileSchema.parse(profile);
  return withTenantContext(tenantId, async (tx) => {
    const [row] = await tx
      .update(practiceProfileVersions)
      .set({ profileJson: parsed })
      .where(and(eq(practiceProfileVersions.id, draftId), eq(practiceProfileVersions.tenantId, tenantId)))
      .returning();
    return row;
  });
}

/**
 * Moves a draft to pending_confirmation, computing its diff against the
 * currently active version — the "show current -> proposed" step from the
 * `customize` skill's workflow.
 */
export async function proposeDraft(tenantId: string, draftId: string, userId: string) {
  return withTenantContext(tenantId, async (tx) => {
    const [draft] = await tx
      .select()
      .from(practiceProfileVersions)
      .where(and(eq(practiceProfileVersions.id, draftId), eq(practiceProfileVersions.tenantId, tenantId)))
      .limit(1);
    if (!draft) throw new Error("Draft not found");

    const [active] = await tx
      .select()
      .from(practiceProfileVersions)
      .where(and(eq(practiceProfileVersions.tenantId, tenantId), eq(practiceProfileVersions.status, "active")))
      .limit(1);

    const diff = active
      ? diffPracticeProfiles(
          active.profileJson as Record<string, unknown>,
          draft.profileJson as Record<string, unknown>
        )
      : diffPracticeProfiles({}, draft.profileJson as Record<string, unknown>);

    const [row] = await tx
      .update(practiceProfileVersions)
      .set({
        status: "pending_confirmation",
        diffFromPrevious: diff,
        proposedBy: userId,
        renderedMarkdown: renderPracticeProfileMarkdown(draft.profileJson as PracticeProfile),
      })
      .where(and(eq(practiceProfileVersions.id, draftId), eq(practiceProfileVersions.tenantId, tenantId)))
      .returning();
    return row;
  });
}

/**
 * Activates a pending_confirmation version: supersedes the current active
 * version (if any) and marks this one active + confirmed. Writes an
 * AuditLog entry (AUDIT_ACTIONS.practiceProfileActivated) in the same
 * transaction so every practice-profile change is reviewable later.
 */
export async function confirmVersion(tenantId: string, versionId: string, userId: string) {
  return withTenantContext(tenantId, async (tx) => {
    const [target] = await tx
      .select()
      .from(practiceProfileVersions)
      .where(and(eq(practiceProfileVersions.id, versionId), eq(practiceProfileVersions.tenantId, tenantId)))
      .limit(1);
    if (!target) throw new Error("Version not found");
    if (target.status !== "pending_confirmation") {
      throw new Error(`Version must be pending_confirmation to activate (was ${target.status})`);
    }

    const [previousActive] = await tx
      .select()
      .from(practiceProfileVersions)
      .where(and(eq(practiceProfileVersions.tenantId, tenantId), eq(practiceProfileVersions.status, "active")))
      .limit(1);

    if (previousActive) {
      await tx
        .update(practiceProfileVersions)
        .set({ status: "superseded" })
        .where(and(eq(practiceProfileVersions.id, previousActive.id), eq(practiceProfileVersions.tenantId, tenantId)));
    }

    const [activated] = await tx
      .update(practiceProfileVersions)
      .set({ status: "active", confirmedBy: userId, confirmedAt: new Date() })
      .where(and(eq(practiceProfileVersions.id, versionId), eq(practiceProfileVersions.tenantId, tenantId)))
      .returning();

    // The full profile before and after: firm configuration, not client data.
    await recordAuditEvent(tx, {
      tenantId,
      actorUserId: userId,
      action: AUDIT_ACTIONS.practiceProfileActivated,
      resourceType: "practice_profile_version",
      resourceId: versionId,
      before: previousActive?.profileJson ?? null,
      after: activated.profileJson,
    });

    return activated;
  });
}
