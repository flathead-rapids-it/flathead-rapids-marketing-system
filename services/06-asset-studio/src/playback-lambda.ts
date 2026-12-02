// AWS Lambda entry for the video playback copy. EventBridge sends catalog.asset.created for videos.
// Own function (own ffmpeg layer, memory and time), same code package and database role as Asset Studio.
import { S3Client } from '@aws-sdk/client-s3';
import { createDb } from '@frys/db';
import { handlePlayback } from './playback.js';

const s3 = new S3Client({ region: process.env.AWS_REGION });
// One event at a time, so one connection is enough.
const db = createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '1' });

export const handler = (event: any) => handlePlayback({ db, s3, bucket: process.env.AWS_S3_ASSETS_BUCKET! }, event);
