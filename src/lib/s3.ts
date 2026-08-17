import "server-only";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

let cachedClient: S3Client | null = null;
function s3Client(): S3Client {
  if (!cachedClient) {
    cachedClient = new S3Client({ region: requireEnv("AWS_REGION") });
  }
  return cachedClient;
}

export function documentsBucket(): string {
  return requireEnv("S3_DOCUMENTS_BUCKET");
}

/**
 * A short-TTL presigned PUT URL for the browser to upload directly to S3.
 * The object key is namespaced by tenant/matter so a leaked URL for one
 * upload can't be reused to write into another tenant's or matter's path
 * (the app-layer check on read, via getDownloadUrl, is what actually
 * enforces isolation — this key shape just avoids accidental collisions).
 */
export async function getUploadUrl(params: {
  tenantId: string;
  matterId: string;
  documentId: string;
  fileName: string;
  contentType: string;
}): Promise<{ url: string; key: string; bucket: string }> {
  const bucket = documentsBucket();
  const key = `tenants/${params.tenantId}/matters/${params.matterId}/documents/${params.documentId}/${params.fileName}`;
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    ContentType: params.contentType,
    ServerSideEncryption: "aws:kms",
  });
  const url = await getSignedUrl(s3Client(), command, { expiresIn: 300 });
  return { url, key, bucket };
}

export async function getDownloadUrl(params: { bucket: string; key: string }): Promise<string> {
  const command = new GetObjectCommand({ Bucket: params.bucket, Key: params.key });
  return getSignedUrl(s3Client(), command, { expiresIn: 300 });
}

/**
 * Direct server-side upload for content the app itself produced (a skill's
 * generated docx), as opposed to getUploadUrl's presigned browser flow for
 * user-supplied files.
 */
export async function putGeneratedDocument(params: {
  tenantId: string;
  matterId: string;
  documentId: string;
  fileName: string;
  contentType: string;
  body: Buffer;
}): Promise<{ key: string; bucket: string }> {
  const bucket = documentsBucket();
  const key = `tenants/${params.tenantId}/matters/${params.matterId}/documents/${params.documentId}/${params.fileName}`;
  await s3Client().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: params.body,
      ContentType: params.contentType,
      ServerSideEncryption: "aws:kms",
    })
  );
  return { key, bucket };
}
