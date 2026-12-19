// AWS Lambda entry for the Reel render. EventBridge sends 'studio.reel.requested' ({ render_id }).
// Own function (ffmpeg layer, more memory and time, few concurrent runs), same code package and database role as Asset Studio.
import './reel-fontenv.js'; // first: fontconfig is read once, when sharp loads
import { S3Client } from '@aws-sdk/client-s3';
import { createDb } from '@frys/db';
import { handleReelRequested } from './reel-render.js';

const s3 = new S3Client({ region: process.env.AWS_REGION });
// One event at a time, so one connection is enough.
const db = createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '1' });

export const handler = (event: any) => handleReelRequested({ db, s3, bucket: process.env.AWS_S3_ASSETS_BUCKET! }, event);
