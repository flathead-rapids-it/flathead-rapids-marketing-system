import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';

const s3 = new S3Client({ region: process.env.AWS_REGION });

/** Long side of a review thumbnail, in pixels. A 12 MP phone photo of 3-5 MB becomes about 20-40 KB. */
export const THUMB_SIDE = 480;

/** A small upright JPEG of a photo. Throws when the bytes are not an image sharp can read (for example HEIC). */
export function renderThumb(original: Buffer): Promise<Buffer> {
  return sharp(original)
    .rotate()
    .resize(THUMB_SIDE, THUMB_SIDE, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 70 })
    .toBuffer();
}

/** Reads the quarantined original and returns its thumbnail. Nothing is written back to S3. */
export async function thumbFor(key: string): Promise<Buffer> {
  const out = await s3.send(new GetObjectCommand({ Bucket: process.env.AWS_S3_QUARANTINE_BUCKET, Key: key }));
  const bytes = await out.Body!.transformToByteArray();
  return renderThumb(Buffer.from(bytes));
}
