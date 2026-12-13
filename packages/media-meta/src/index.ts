// When was this photo or video taken? Read from the file itself, never trusted
// from the uploader. Returns null when the file does not say.
//
// Only the time is read. GPS location in the file is ignored on purpose: these are
// photos of children, and where they were is not something the catalog keeps.
import { GetObjectCommand, HeadObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import exifr from 'exifr';
import { parseExifDate, plausible } from './time';
import { videoCreationTime, type ReadRange } from './video';

export { parseExifDate, plausible, wallClockToDate, HOME_TIME_ZONE } from './time';
export { sha256OfObject } from './hash';
export { videoCreationTime, mvhdCreationTime, type ReadRange } from './video';

// EXIF sits near the start of JPEG and HEIC files. 256 KB covers phones in practice.
const IMAGE_HEAD_BYTES = 256 * 1024;

const EXIF_FIELDS = ['DateTimeOriginal', 'CreateDate', 'OffsetTimeOriginal', 'OffsetTimeDigitized', 'OffsetTime'];

/** Capture time from the first bytes of an image. */
export async function imageCaptureTime(head: Uint8Array): Promise<Date | null> {
  let tags: Record<string, unknown> | undefined;
  try {
    tags = await exifr.parse(Buffer.from(head), { pick: EXIF_FIELDS, reviveValues: false, translateValues: false });
  } catch {
    return null; // not a format exifr knows, or no EXIF
  }
  if (!tags) return null;
  const raw = tags.DateTimeOriginal ?? tags.CreateDate;
  const offset = tags.OffsetTimeOriginal ?? tags.OffsetTimeDigitized ?? tags.OffsetTime;
  return plausible(parseExifDate(raw, offset));
}

/** Reads a byte range of an S3 object. */
export function s3RangeReader(s3: S3Client, bucket: string, key: string): ReadRange {
  return async (start, end) => {
    if (end <= start) return new Uint8Array();
    const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: `bytes=${start}-${end - 1}` }));
    return out.Body ? new Uint8Array(await out.Body.transformToByteArray()) : new Uint8Array();
  };
}

/**
 * Capture time of a file in S3. Never throws: a missing time must not stop a
 * photo from being screened or cataloged.
 */
export async function readCaptureTime(
  s3: S3Client,
  bucket: string,
  key: string,
  mimeType: string | null | undefined,
  log: (msg: string, detail: unknown) => void = (m, d) => console.warn(m, d)
): Promise<Date | null> {
  const read = s3RangeReader(s3, bucket, key);
  try {
    if (mimeType?.startsWith('image/')) return await imageCaptureTime(await read(0, IMAGE_HEAD_BYTES));
    if (mimeType === 'video/mp4' || mimeType === 'video/quicktime') {
      const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      return plausible(await videoCreationTime(read, Number(head.ContentLength ?? 0)));
    }
    return null;
  } catch (err) {
    log('readCaptureTime failed', { bucket, key, err: String(err) });
    return null;
  }
}
