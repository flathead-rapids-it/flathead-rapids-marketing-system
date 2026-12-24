// AWS Lambda entry for creative renders (infra/terraform/creatives.tf). EventBridge 'studio.creative.requested' -> SQS -> here.
// Same code package, ffmpeg layer and database role as the Reel render. The queue lets at most 2 run at once.
import './reel-fontenv.js'; // first: fontconfig is read once, when sharp loads
import { S3Client } from '@aws-sdk/client-s3';
import { createDb } from '@frys/db';
import { handleCreativeMessages, type QueueEvent } from './creative-render/dispatch.js';

const s3 = new S3Client({ region: process.env.AWS_REGION });
// One job at a time per instance, so one connection is enough.
const db = createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '1' });

export const handler = (event: QueueEvent) => handleCreativeMessages({ db, s3, bucket: process.env.AWS_S3_ASSETS_BUCKET! }, event);
