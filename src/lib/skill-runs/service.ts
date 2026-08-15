import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { withTenantContext } from "@/db/client";
import { skillRuns } from "@/db/schema";

export async function listSkillRuns(tenantId: string, matterId: string) {
  return withTenantContext(tenantId, (tx) =>
    tx
      .select()
      .from(skillRuns)
      .where(and(eq(skillRuns.tenantId, tenantId), eq(skillRuns.matterId, matterId)))
      .orderBy(desc(skillRuns.createdAt))
  );
}

export async function getSkillRun(tenantId: string, runId: string) {
  return withTenantContext(tenantId, async (tx) => {
    const rows = await tx
      .select()
      .from(skillRuns)
      .where(and(eq(skillRuns.id, runId), eq(skillRuns.tenantId, tenantId)))
      .limit(1);
    return rows[0] ?? null;
  });
}
