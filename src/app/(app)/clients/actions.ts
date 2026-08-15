"use server";

import { revalidatePath } from "next/cache";
import { getCurrentTenant } from "@/lib/tenant";
import { createClient, type NewClientInput } from "@/lib/matters/service";

export async function createClientAction(input: NewClientInput) {
  const { tenant } = await getCurrentTenant();
  const row = await createClient(tenant.id, input);
  revalidatePath("/clients");
  return row;
}
