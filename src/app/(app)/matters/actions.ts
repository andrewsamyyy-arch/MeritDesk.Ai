"use server";

import { revalidatePath } from "next/cache";
import { EDITOR_ROLES, getCurrentTenant, requireRole } from "@/lib/tenant";
import { createMatter, addMatterParty, type NewMatterInput } from "@/lib/matters/service";
import { matterPartyRoleEnum } from "@/db/schema";
import { initiateDocumentUpload, getDocumentDownloadUrl, requestDocumentIngest } from "@/lib/documents/service";
import { documentTypeEnum } from "@/db/schema";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function createMatterAction(input: NewMatterInput) {
  const { tenant, membership } = await getCurrentTenant();
  requireRole(membership, EDITOR_ROLES, "create matters");
  const row = await createMatter(tenant.id, input);
  revalidatePath("/matters");
  return row;
}

export async function addMatterPartyAction(
  matterId: string,
  clientId: string,
  role: (typeof matterPartyRoleEnum.enumValues)[number]
) {
  const { tenant, membership } = await getCurrentTenant();
  requireRole(membership, EDITOR_ROLES, "add parties to a matter");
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
  if (typeof params.matterId !== "string" || !UUID_RE.test(params.matterId)) {
    throw new Error("Invalid matter id");
  }
  const { tenant, membership, userId } = await getCurrentTenant();
  requireRole(membership, EDITOR_ROLES, "upload documents");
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

/**
 * Queues the malware scan and text extraction for an uploaded document. The
 * uploader calls this once its browser PUT to S3 has succeeded; the matter
 * page calls it again for a document whose scan errored or stalled.
 */
export async function requestDocumentIngestAction(documentId: string) {
  // Arrives from the browser: check the shape before it reaches a uuid column.
  if (typeof documentId !== "string" || !UUID_RE.test(documentId)) {
    throw new Error("Invalid document id");
  }
  const { tenant, membership } = await getCurrentTenant();
  requireRole(membership, EDITOR_ROLES, "queue document scans");
  const { matterId } = await requestDocumentIngest(tenant.id, documentId);
  revalidatePath(`/matters/${matterId}`);
}

export async function getDocumentDownloadUrlAction(documentId: string) {
  // Arrives from the browser: check the shape before it reaches a uuid column.
  if (typeof documentId !== "string" || !UUID_RE.test(documentId)) {
    throw new Error("Invalid document id");
  }
  // Open to every role, read_only included. Refuses any document that has
  // not passed the malware scan; audits every URL issued and every refusal.
  const { tenant, userId } = await getCurrentTenant();
  return getDocumentDownloadUrl(tenant.id, documentId, userId);
}
