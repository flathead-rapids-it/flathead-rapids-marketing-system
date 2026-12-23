// Reads the original from S3, crops and resizes it with sharp, and writes a JPEG back.
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import type { Box } from './crop.js';

/** Longest side of the copy sent to Rekognition. Keeps it under the 5 MB byte limit. */
const DETECT_MAX_SIDE = 1600;

export interface Source {
  data: Buffer;
  /** Size of the image as people see it, after EXIF rotation. */
  width: number;
  height: number;
}

export async function loadSource(s3: S3Client, bucket: string, key: string): Promise<Source> {
  const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!out.Body) throw new Error(`Empty object ${key}`);
  const data = Buffer.from(await out.Body.transformToByteArray());
  const meta = await sharp(data).metadata();
  if (!meta.width || !meta.height) throw new Error(`Cannot read image size of ${key}`);
  // EXIF orientation 5-8 means the stored pixels are turned a quarter.
  const turned = (meta.orientation ?? 1) >= 5;
  return { data, width: turned ? meta.height : meta.width, height: turned ? meta.width : meta.height };
}

/** A small upright JPEG for face and label detection. */
export function detectionCopy(src: Source): Promise<Buffer> {
  return sharp(src.data).rotate().resize(DETECT_MAX_SIDE, DETECT_MAX_SIDE, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
}

export async function renderVariant(src: Source, crop: Box, width: number, height: number): Promise<Buffer> {
  return sharp(src.data)
    .rotate()
    .extract({ left: crop.x, top: crop.y, width: crop.w, height: crop.h })
    .resize(width, height, { fit: 'cover' })
    .jpeg({ quality: 88 })
    .toBuffer();
}

/** `cacheControl`: face crops pass 'private, no-store' so the edge does not keep a picture of a child after it is deleted. */
export async function putJpeg(s3: S3Client, bucket: string, key: string, body: Buffer, cacheControl?: string): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'image/jpeg', ...(cacheControl ? { CacheControl: cacheControl } : {}) }));
}
