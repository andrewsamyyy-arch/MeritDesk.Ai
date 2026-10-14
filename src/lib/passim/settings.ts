import "server-only";
import { and, eq } from "drizzle-orm";
import { withTenantContext, type db } from "@/db/client";
import { tenantPassimSettings } from "@/db/schema";
import { AUDIT_ACTIONS, recordAuditEvent } from "@/lib/audit/service";
import { isPassimConfigured } from "@/services/passim/config";
import { PASSIM_DISCLOSURE_VERSION } from "./disclosure";

// Each firm's opt-in to Passim research in its skill runs. Off unless an
// owner/admin turns it on after reading the disclosure on the Firm page
// (PASSIM_SETTING_ROLES, checked by the Server Action); every change is
// audited in the same transaction. A run stores whether Passim was on when it
// was queued (input_snapshot.passim) and uses it only if it is still on when
// the run starts (src/services/skill-runner/run.ts), so turning it off stops
// Passim requests in runs already queued.

export class PassimSettingRequestError extends Error {}

export type PassimSettingView = {
  enabled: boolean;
  updatedBy: string | null;
  updatedAt: Date | null;
  enabledAt: Date | null;
  /** The disclosure version accepted with the last change; null before any change. */
  disclosureVersion: string | null;
};

type Tx = typeof db;

/** Whether the firm has Passim research on, read in the caller's tenant transaction. No row means off. */
export async function loadPassimEnabled(tx: Tx, tenantId: string): Promise<boolean> {
  const [row] = await tx
    .select({ enabled: tenantPassimSettings.enabled })
    .from(tenantPassimSettings)
    .where(eq(tenantPassimSettings.tenantId, tenantId))
    .limit(1);
  return row?.enabled ?? false;
}

/** The firm's setting, for the Firm page. */
export async function getPassimSettingView(tenantId: string): Promise<PassimSettingView> {
  return withTenantContext(tenantId, async (tx) => {
    const [row] = await tx
      .select()
      .from(tenantPassimSettings)
      .where(eq(tenantPassimSettings.tenantId, tenantId))
      .limit(1);
    return {
      enabled: row?.enabled ?? false,
      updatedBy: row?.updatedBy ?? null,
      updatedAt: row?.updatedAt ?? null,
      enabledAt: row?.enabledAt ?? null,
      disclosureVersion: row?.disclosureVersion ?? null,
    };
  });
}

/**
 * Turns Passim research on or off for the firm, with its audit entry in the
 * same transaction. Turning it on requires Passim to be configured for the
 * deployment and the caller to have accepted the current disclosure text
 * (acceptedDisclosureVersion). Setting it to what it already is changes
 * nothing and writes no audit entry.
 */
export async function setPassimEnabled(params: {
  tenantId: string;
  userId: string;
  enabled: boolean;
  acceptedDisclosureVersion: string | null;
}): Promise<PassimSettingView> {
  const { tenantId, userId, enabled } = params;
  if (enabled && !isPassimConfigured()) {
    throw new PassimSettingRequestError(
      "Passim is not configured for this deployment (PASSIM_MCP_URL and PASSIM_MCP_TOKEN), so it cannot be turned on."
    );
  }
  if (enabled && params.acceptedDisclosureVersion !== PASSIM_DISCLOSURE_VERSION) {
    throw new PassimSettingRequestError(
      "Read the text above and tick the box to confirm before turning Passim research on. If it changed while the page was open, reload the page."
    );
  }
  return withTenantContext(tenantId, async (tx) => {
    // Locks the firm's row (when there is one), so two owner/admins changing it at once are serialized.
    const [existing] = await tx
      .select()
      .from(tenantPassimSettings)
      .where(eq(tenantPassimSettings.tenantId, tenantId))
      .limit(1)
      .for("update");
    const wasEnabled = existing?.enabled ?? false;
    if (existing && wasEnabled === enabled) {
      return {
        enabled,
        updatedBy: existing.updatedBy,
        updatedAt: existing.updatedAt,
        enabledAt: existing.enabledAt,
        disclosureVersion: existing.disclosureVersion,
      };
    }
    const now = new Date();
    const values = {
      enabled,
      disclosureVersion: PASSIM_DISCLOSURE_VERSION,
      updatedBy: userId,
      updatedAt: now,
      enabledAt: enabled ? now : (existing?.enabledAt ?? null),
    };
    const [saved] = existing
      ? await tx
          .update(tenantPassimSettings)
          .set(values)
          .where(and(eq(tenantPassimSettings.id, existing.id), eq(tenantPassimSettings.tenantId, tenantId)))
          .returning()
      : await tx
          .insert(tenantPassimSettings)
          .values({ tenantId, ...values })
          .onConflictDoUpdate({ target: tenantPassimSettings.tenantId, set: values })
          .returning();
    await recordAuditEvent(tx, {
      tenantId,
      actorUserId: userId,
      action: enabled ? AUDIT_ACTIONS.passimResearchEnabled : AUDIT_ACTIONS.passimResearchDisabled,
      resourceType: "passim_setting",
      resourceId: saved.id,
      before: { enabled: wasEnabled },
      after: { enabled, disclosureVersion: PASSIM_DISCLOSURE_VERSION },
    });
    return {
      enabled: saved.enabled,
      updatedBy: saved.updatedBy,
      updatedAt: saved.updatedAt,
      enabledAt: saved.enabledAt,
      disclosureVersion: saved.disclosureVersion,
    };
  });
}
