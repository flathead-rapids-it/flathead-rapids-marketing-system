import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const s3 = new S3Client({ region: process.env.AWS_REGION });

/** Seconds a library view link works. Short, so a copied link soon stops working. */
export const VIEW_LINK_SECONDS = 900;

/** A short-lived link to view one private file. Null when there is no key. */
export async function viewUrl(key: string | null | undefined): Promise<string | null> {
  if (!key) return null;
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: process.env.AWS_S3_ASSETS_BUCKET, Key: key }), {
    expiresIn: VIEW_LINK_SECONDS,
  });
}
