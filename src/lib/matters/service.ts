import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { withTenantContext } from "@/db/client";
import { clients, matters, matterParties, matterPartyRoleEnum } from "@/db/schema";

export type NewClientInput = {
  fullName: string;
  aNumber?: string;
  dateOfBirth?: string;
  countryOfBirth?: string;
  primaryLanguage?: string;
  contactEmail?: string;
  contactPhone?: string;
};

export async function listClients(tenantId: string) {
  return withTenantContext(tenantId, (tx) =>
    tx.select().from(clients).where(eq(clients.tenantId, tenantId)).orderBy(desc(clients.createdAt))
  );
}

export async function createClient(tenantId: string, input: NewClientInput) {
  return withTenantContext(tenantId, async (tx) => {
    const [row] = await tx.insert(clients).values({ tenantId, ...input }).returning();
    return row;
  });
}

export type NewMatterInput = {
  caseType: string;
  venue?: string;
  circuit?: string;
  court?: string;
  ntaDate?: string;
  oneYearClockDate?: string;
  nextHearingDate?: string;
  assignedAttorneyUserId?: string;
};

export async function listMatters(tenantId: string) {
  return withTenantContext(tenantId, (tx) =>
    tx.select().from(matters).where(eq(matters.tenantId, tenantId)).orderBy(desc(matters.createdAt))
  );
}

export async function getMatter(tenantId: string, matterId: string) {
  return withTenantContext(tenantId, async (tx) => {
    const rows = await tx
      .select()
      .from(matters)
      .where(and(eq(matters.id, matterId), eq(matters.tenantId, tenantId)))
      .limit(1);
    return rows[0] ?? null;
  });
}

export async function createMatter(tenantId: string, input: NewMatterInput) {
  return withTenantContext(tenantId, async (tx) => {
    const [row] = await tx.insert(matters).values({ tenantId, ...input }).returning();
    return row;
  });
}

export async function listMatterParties(tenantId: string, matterId: string) {
  return withTenantContext(tenantId, (tx) =>
    tx
      .select({
        id: matterParties.id,
        role: matterParties.role,
        client: clients,
      })
      .from(matterParties)
      .innerJoin(clients, eq(clients.id, matterParties.clientId))
      .where(and(eq(matterParties.tenantId, tenantId), eq(matterParties.matterId, matterId)))
  );
}

export async function addMatterParty(
  tenantId: string,
  matterId: string,
  clientId: string,
  role: (typeof matterPartyRoleEnum.enumValues)[number]
) {
  return withTenantContext(tenantId, async (tx) => {
    const [row] = await tx.insert(matterParties).values({ tenantId, matterId, clientId, role }).returning();
    return row;
  });
}
