"use server";

import { revalidatePath } from "next/cache";
import { EDITOR_ROLES, getCurrentTenant, requireRole } from "@/lib/tenant";
import { createClient, type NewClientInput } from "@/lib/matters/service";

export async function createClientAction(input: NewClientInput) {
  const { tenant, membership } = await getCurrentTenant();
  requireRole(membership, EDITOR_ROLES, "add clients");
  const row = await createClient(tenant.id, input);
  revalidatePath("/clients");
  return row;
}
