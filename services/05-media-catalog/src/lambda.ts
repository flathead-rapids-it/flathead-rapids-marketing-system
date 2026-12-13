/**
 * Lambda handler for EventBridge events.
 * Handles:
 *   - media.guard.approved    → move S3 file from quarantine→library, run Rekognition detectLabels, create asset record, fire catalog event
 *   - media.uploaded.authenticated → same pipeline for authenticated uploads that skipped guard
 */
import {
  S3Client,
  CopyObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import {
  RekognitionClient,
  DetectLabelsCommand,
  DetectFacesCommand,
} from '@aws-sdk/client-rekognition';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { createDb } from '@frys/db';
import { readCaptureTime, sha256OfObject } from '@frys/media-meta';
import { addAutoTags } from './tags.js';
import { deriveClubTags } from './clubTags.js';
import type {
  MediaGuardApprovedEvent,
  MediaUploadedAuthenticatedEvent,
  CatalogAssetCreatedEvent,
} from '@frys/event-schemas';

const s3 = new S3Client({ region: process.env.AWS_REGION });
const rekognition = new RekognitionClient({ region: process.env.AWS_REGION });
const eb = new EventBridgeClient({ region: process.env.AWS_REGION });

// A function handles one event at a time, so it needs very few connections.
const db = createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '2' });

const ASSETS_BUCKET = process.env.AWS_S3_ASSETS_BUCKET!;
const STAGING_BUCKET = process.env.AWS_S3_STAGING_BUCKET!;
const QUARANTINE_BUCKET = process.env.AWS_S3_QUARANTINE_BUCKET!;

interface EventBridgeDetail {
  source: string;
  'detail-type': string;
  detail: Record<string, unknown>;
}

export function isThrottle(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  return name === 'ThrottlingException' || name === 'ProvisionedThroughputExceededException';
}

/** Club tags (portrait, group shot, smiling, soccer...) from Rekognition labels and face details. See clubTags.ts. */
async function detectTags(bucket: string, key: string): Promise<string[]> {
  try {
    const Image = { S3Object: { Bucket: bucket, Name: key } };
    const labels = await rekognition.send(new DetectLabelsCommand({ Image, MaxLabels: 40, MinConfidence: 55 }));
    // Faces are optional: a failure other than a throttle still gives the label-based tags.
    let faces: Parameters<typeof deriveClubTags>[1] = [];
    try {
      faces = (await rekognition.send(new DetectFacesCommand({ Image, Attributes: ['ALL'] }))).FaceDetails ?? [];
    } catch (err) {
      if (isThrottle(err)) throw err;
      console.error('detectFaces failed', { bucket, key, err: String(err) });
    }
    return deriveClubTags(labels.Labels ?? [], faces ?? []);
  } catch (err) {
    // A busy Rekognition must not look like "no tags". Rethrow so EventBridge retries the event.
    if (isThrottle(err)) throw err;
    // Rekognition may not support every file type. Log it so a permission problem is visible.
    console.error('detectTags failed', { bucket, key, err: String(err) });
    return [];
  }
}

export function mediaTypeFor(mimeType: string): 'photo' | 'video' | 'document' {
  if (mimeType.startsWith('image/')) return 'photo';
  if (mimeType.startsWith('video/')) return 'video';
  return 'document';
}

/** Copies a file into the library bucket and deletes the original. Returns the library key. */
async function moveToAssets(sourceBucket: string, storageKey: string): Promise<string> {
  const destKey = `assets/${storageKey}`;
  try {
    await s3.send(
      new CopyObjectCommand({
        Bucket: ASSETS_BUCKET,
        CopySource: `${sourceBucket}/${storageKey}`,
        Key: destKey,
      })
    );
  } catch (err) {
    // An EventBridge retry (for example after a Rekognition throttle) finds the file already moved.
    if ((err as { name?: string })?.name !== 'NoSuchKey') throw err;
    return destKey;
  }
  await s3.send(new DeleteObjectCommand({ Bucket: sourceBucket, Key: storageKey }));
  return destKey;
}

/** SHA-256 of a photo: the one ingest sent, else read from the library bucket. Never throws, never blocks cataloging. */
async function contentHashOf(known: string | undefined, bucket: string, key: string, mimeType: string): Promise<string | null> {
  if (known) return known;
  if (!mimeType.startsWith('image/')) return null;
  try {
    return await sha256OfObject(s3, bucket, key);
  } catch (err) {
    console.error('hash failed, continuing without it', { key, err: String(err) });
    return null;
  }
}

async function createAsset(params: {
  fileId: string;
  storageKey: string;
  userId: string | null;
  mimeType: string;
  sizeBytes: number;
  tags: string[];
  capturedAt: Date | null;
  contentSha256?: string | null;
  uploader?: { name?: string; kind?: string; contact?: string };
}): Promise<string> {
  const mediaType = mediaTypeFor(params.mimeType);

  const { rows } = await db.query(
    `INSERT INTO media_assets
       (file_id, media_type, storage_key, original_name, mime_type, size_bytes, tags, uploaded_by, captured_at, sort_at,
        uploader_name, uploader_contact_kind, uploader_contact, rating, name_sort, content_sha256)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($9::timestamptz, NOW()), $10, $11, $12, 0, $13, $14)
     ON CONFLICT (file_id) DO NOTHING
     RETURNING id`,
    [
      params.fileId,
      mediaType,
      params.storageKey,
      params.storageKey.split('/').pop() ?? params.fileId,
      params.mimeType,
      params.sizeBytes,
      JSON.stringify(params.tags),
      params.userId,
      params.capturedAt,
      params.uploader?.name ?? null,
      params.uploader?.kind ?? null,
      params.uploader?.contact ?? null,
      // Sort key for the name sort: lowercase (DSQL sorts case-sensitively) and short (an index key is limited to 1 KiB).
      (params.storageKey.split('/').pop() ?? params.fileId).toLowerCase().slice(0, 200),
      params.contentSha256 ?? null,
    ]
  );

  const assetId: string = rows[0]?.id ?? '';
  // Dual write: the JSON list above is the read copy, these are the links the tag filter will use.
  if (assetId) await addAutoTags(assetId, params.tags);
  return assetId;
}

export async function handler(event: EventBridgeDetail): Promise<void> {
  const detailType = event['detail-type'];

  if (detailType === 'media.guard.approved') {
    const detail = event.detail as MediaGuardApprovedEvent['detail'];
    const { file_id, storage_key, mime_type, size_bytes } = detail;
    const uploader = { name: detail.uploader_name, kind: detail.uploader_contact_kind, contact: detail.uploader_contact };

    // Anonymous uploads wait in the quarantine bucket until Media Guard clears them.
    const destKey = await moveToAssets(QUARANTINE_BUCKET, storage_key);
    const tags = await detectTags(ASSETS_BUCKET, destKey);
    const capturedAt = await readCaptureTime(s3, ASSETS_BUCKET, destKey, mime_type);
    const contentSha256 = await contentHashOf(detail.content_sha256, ASSETS_BUCKET, destKey, mime_type);

    const assetId = await createAsset({
      fileId: file_id,
      storageKey: destKey,
      userId: null,
      mimeType: mime_type,
      sizeBytes: size_bytes,
      tags,
      capturedAt,
      contentSha256,
      uploader,
    });

    if (assetId) {
      await eb.send(
        new PutEventsCommand({
          Entries: [
            {
              Source: 'frys.catalog',
              DetailType: 'catalog.asset.created',
              Detail: JSON.stringify({
                asset_id: assetId,
                media_type: mediaTypeFor(mime_type),
                tags,
              } satisfies CatalogAssetCreatedEvent['detail']),
              EventBusName: process.env.AWS_EVENTBRIDGE_BUS,
            },
          ],
        })
      );

      await db.query(
        "INSERT INTO events (event_type, source, payload) VALUES ('catalog.asset.created', 'lambda', $1)",
        [JSON.stringify({ asset_id: assetId, file_id, tags })]
      );
    }
    return;
  }

  if (detailType === 'media.uploaded.authenticated') {
    const detail = event.detail as MediaUploadedAuthenticatedEvent['detail'];
    const { file_id, storage_key, user_id, mime_type, size_bytes } = detail;
    const uploader = { name: detail.uploader_name, kind: detail.uploader_contact_kind, contact: detail.uploader_contact };

    const destKey = await moveToAssets(STAGING_BUCKET, storage_key);
    const tags = await detectTags(ASSETS_BUCKET, destKey);
    const capturedAt = await readCaptureTime(s3, ASSETS_BUCKET, destKey, mime_type);
    const contentSha256 = await contentHashOf(detail.content_sha256, ASSETS_BUCKET, destKey, mime_type);

    const assetId = await createAsset({
      fileId: file_id,
      storageKey: destKey,
      userId: user_id,
      mimeType: mime_type,
      sizeBytes: size_bytes,
      tags,
      capturedAt,
      contentSha256,
      uploader,
    });

    if (assetId) {
      const mediaType = mediaTypeFor(mime_type);

      await eb.send(
        new PutEventsCommand({
          Entries: [
            {
              Source: 'frys.catalog',
              DetailType: 'catalog.asset.created',
              Detail: JSON.stringify({
                asset_id: assetId,
                media_type: mediaType,
                tags,
              } satisfies CatalogAssetCreatedEvent['detail']),
              EventBusName: process.env.AWS_EVENTBRIDGE_BUS,
            },
          ],
        })
      );

      await db.query(
        "INSERT INTO events (event_type, source, payload) VALUES ('catalog.asset.created', 'lambda', $1)",
        [JSON.stringify({ asset_id: assetId, file_id, tags })]
      );
    }
    return;
  }
}
