import "server-only";
import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { withTenantContext } from "@/db/client";
import { documents, documentTypeEnum } from "@/db/schema";
import { getUploadUrl, getDownloadUrl, putGeneratedDocument } from "@/lib/s3";

export async function listDocuments(tenantId: string, matterId: string) {
  return withTenantContext(tenantId, (tx) =>
    tx
      .select()
      .from(documents)
      .where(and(eq(documents.tenantId, tenantId), eq(documents.matterId, matterId)))
      .orderBy(desc(documents.createdAt))
  );
}

/**
 * Step 1 of upload: create the Document row (status: malware scan pending)
 * and hand back a presigned PUT URL. The row exists before the bytes do so
 * every document is always traceable in the audit trail even if the
 * browser upload never completes.
 */
export async function initiateDocumentUpload(params: {
  tenantId: string;
  matterId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  type: (typeof documentTypeEnum.enumValues)[number];
  uploadedBy: string;
}) {
  return withTenantContext(params.tenantId, async (tx) => {
    const [row] = await tx
      .insert(documents)
      .values({
        tenantId: params.tenantId,
        matterId: params.matterId,
        type: params.type,
        fileName: params.fileName,
        mimeType: params.contentType,
        sizeBytes: params.sizeBytes,
        s3Key: "", // filled in below once we know the document id
        s3Bucket: "",
        uploadedBy: params.uploadedBy,
        malwareScanStatus: "pending",
      })
      .returning();

    const { url, key, bucket } = await getUploadUrl({
      tenantId: params.tenantId,
      matterId: params.matterId,
      documentId: row.id,
      fileName: params.fileName,
      contentType: params.contentType,
    });

    const [updated] = await tx
      .update(documents)
      .set({ s3Key: key, s3Bucket: bucket })
      .where(eq(documents.id, row.id))
      .returning();

    return { document: updated, uploadUrl: url };
  });
}

/**
 * Records a document the app generated itself (e.g. a skill's docx output),
 * as opposed to initiateDocumentUpload's two-step flow for browser uploads.
 * Content is already known and trusted at call time, so this skips the
 * pending-scan state and writes the row and the S3 object together.
 */
export async function createGeneratedDocument(params: {
  tenantId: string;
  matterId: string;
  fileName: string;
  contentType: string;
  body: Buffer;
  uploadedBy: string;
  type: (typeof documentTypeEnum.enumValues)[number];
}) {
  const documentId = crypto.randomUUID();
  const { key, bucket } = await putGeneratedDocument({
    tenantId: params.tenantId,
    matterId: params.matterId,
    documentId,
    fileName: params.fileName,
    contentType: params.contentType,
    body: params.body,
  });

  return withTenantContext(params.tenantId, async (tx) => {
    const [row] = await tx
      .insert(documents)
      .values({
        id: documentId,
        tenantId: params.tenantId,
        matterId: params.matterId,
        type: params.type,
        fileName: params.fileName,
        mimeType: params.contentType,
        sizeBytes: params.body.length,
        s3Key: key,
        s3Bucket: bucket,
        uploadedBy: params.uploadedBy,
        malwareScanStatus: "clean",
      })
      .returning();
    return row;
  });
}

export async function getDocumentDownloadUrl(tenantId: string, documentId: string) {
  return withTenantContext(tenantId, async (tx) => {
    const rows = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.tenantId, tenantId)))
      .limit(1);
    const doc = rows[0];
    if (!doc) throw new Error("Document not found");
    return getDownloadUrl({ bucket: doc.s3Bucket, key: doc.s3Key });
  });
}
