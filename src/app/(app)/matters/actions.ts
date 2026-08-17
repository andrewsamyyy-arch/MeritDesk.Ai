"use server";

import { revalidatePath } from "next/cache";
import { getCurrentTenant } from "@/lib/tenant";
import { createMatter, addMatterParty, type NewMatterInput } from "@/lib/matters/service";
import { matterPartyRoleEnum } from "@/db/schema";
import { initiateDocumentUpload, getDocumentDownloadUrl } from "@/lib/documents/service";
import { documentTypeEnum } from "@/db/schema";

export async function createMatterAction(input: NewMatterInput) {
  const { tenant } = await getCurrentTenant();
  const row = await createMatter(tenant.id, input);
  revalidatePath("/matters");
  return row;
}

export async function addMatterPartyAction(
  matterId: string,
  clientId: string,
  role: (typeof matterPartyRoleEnum.enumValues)[number]
) {
  const { tenant } = await getCurrentTenant();
  const row = await addMatterParty(tenant.id, matterId, clientId, role);
  revalidatePath(`/matters/${matterId}`);
  return row;
}

export async function initiateDocumentUploadAction(params: {
  matterId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  type: (typeof documentTypeEnum.enumValues)[number];
}) {
  const { tenant, userId } = await getCurrentTenant();
  const result = await initiateDocumentUpload({
    tenantId: tenant.id,
    matterId: params.matterId,
    fileName: params.fileName,
    contentType: params.contentType,
    sizeBytes: params.sizeBytes,
    type: params.type,
    uploadedBy: userId,
  });
  revalidatePath(`/matters/${params.matterId}`);
  return result;
}

export async function getDocumentDownloadUrlAction(documentId: string) {
  const { tenant } = await getCurrentTenant();
  return getDocumentDownloadUrl(tenant.id, documentId);
}
