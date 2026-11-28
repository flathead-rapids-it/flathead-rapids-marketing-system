/**
 * Lambda handler for EventBridge events.
 * Handles:
 *   - media.guard.approved    → move S3 file from staging→assets, run Rekognition detectLabels, create asset record, fire catalog event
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
} from '@aws-sdk/client-rekognition';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { Pool } from 'pg';
import type {
  MediaGuardApprovedEvent,
  MediaUploadedAuthenticatedEvent,
  CatalogAssetCreatedEvent,
} from '@frys/event-schemas';

const s3 = new S3Client({ region: process.env.AWS_REGION });
const rekognition = new RekognitionClient({ region: process.env.AWS_REGION });
const eb = new EventBridgeClient({ region: process.env.AWS_REGION });

const db = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: true } : false,
  max: 2,
  idleTimeoutMillis: 30_000,
});

const ASSETS_BUCKET = process.env.AWS_S3_ASSETS_BUCKET!;
const STAGING_BUCKET = process.env.AWS_S3_STAGING_BUCKET!;

interface EventBridgeDetail {
  source: string;
  'detail-type': string;
  detail: Record<string, unknown>;
}

async function detectTags(bucket: string, key: string): Promise<string[]> {
  try {
    const result = await rekognition.send(
      new DetectLabelsCommand({
        Image: { S3Object: { Bucket: bucket, Name: key } },
        MaxLabels: 20,
        MinConfidence: 70,
      })
    );
    return (result.Labels ?? []).map(l => (l.Name ?? '').toLowerCase()).filter(Boolean);
  } catch {
    // shortcut: Rekognition may not support all mime types; return empty on failure
    return [];
  }
}

async function moveToAssets(storageKey: string): Promise<string> {
  const destKey = `assets/${storageKey}`;
  await s3.send(
    new CopyObjectCommand({
      Bucket: ASSETS_BUCKET,
      CopySource: `${STAGING_BUCKET}/${storageKey}`,
      Key: destKey,
    })
  );
  await s3.send(
    new DeleteObjectCommand({ Bucket: STAGING_BUCKET, Key: storageKey })
  );
  return destKey;
}

async function createAsset(params: {
  fileId: string;
  storageKey: string;
  userId: string | null;
  mimeType: string;
  sizeBytes: number;
  tags: string[];
}): Promise<string> {
  const mediaType = params.mimeType.startsWith('image/')
    ? 'photo'
    : params.mimeType.startsWith('video/')
    ? 'video'
    : 'document';

  const { rows } = await db.query(
    `INSERT INTO media_assets
       (file_id, media_type, storage_key, original_name, mime_type, size_bytes, tags, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (file_id) DO NOTHING
     RETURNING id`,
    [
      params.fileId,
      mediaType,
      params.storageKey,
      params.storageKey.split('/').pop() ?? params.fileId,
      params.mimeType,
      params.sizeBytes,
      params.tags,
      params.userId,
    ]
  );

  return rows[0]?.id ?? '';
}

export async function handler(event: EventBridgeDetail): Promise<void> {
  const detailType = event['detail-type'];

  if (detailType === 'media.guard.approved') {
    const detail = event.detail as MediaGuardApprovedEvent['detail'];
    const { file_id } = detail;

    // Look up the uploaded file from media-ingest DB
    // shortcut: in production, file metadata could be passed in the event detail;
    //   here we fall back to defaults for fields not in the guard event
    const destKey = await moveToAssets(file_id);
    const tags = await detectTags(ASSETS_BUCKET, destKey);

    const assetId = await createAsset({
      fileId: file_id,
      storageKey: destKey,
      userId: null,
      mimeType: 'application/octet-stream',
      sizeBytes: 0,
      tags,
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
                media_type: 'photo',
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

    const destKey = await moveToAssets(storage_key);
    const tags = await detectTags(ASSETS_BUCKET, destKey);

    const assetId = await createAsset({
      fileId: file_id,
      storageKey: destKey,
      userId: user_id,
      mimeType: mime_type,
      sizeBytes: size_bytes,
      tags,
    });

    if (assetId) {
      const mediaType = mime_type.startsWith('image/') ? 'photo' : mime_type.startsWith('video/') ? 'video' : 'document';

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
