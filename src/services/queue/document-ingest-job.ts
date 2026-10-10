import "server-only";

export const DOCUMENT_INGEST_QUEUE = "document-ingest";

export type DocumentIngestJobData = {
  documentId: string;
  tenantId: string;
};
