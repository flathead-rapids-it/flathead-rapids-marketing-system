// SHA-256 of a file in S3, read by the server. A hash sent by the browser is never trusted.
import { createHash } from 'node:crypto';
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { Readable } from 'node:stream';

/** Hex SHA-256 of every byte in an S3 object. Streams, so a 50 MB file is not held in memory. */
export async function sha256OfObject(s3: S3Client, bucket: string, key: string): Promise<string> {
  const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!out.Body) throw new Error('Empty S3 body');
  const hash = createHash('sha256');
  for await (const chunk of out.Body as Readable) hash.update(chunk as Uint8Array);
  return hash.digest('hex');
}
