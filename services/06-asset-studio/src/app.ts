// The Express app, without a server. index.ts runs it locally or in a container;
// api.ts runs it on AWS Lambda.
import express from 'express';
import { RekognitionClient } from '@aws-sdk/client-rekognition';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { db } from './db/client.js';
import { createVariantsRouter } from './routes/variants.js';
import { createPlanRouter } from './routes/plan.js';

const region = process.env.AWS_REGION;
const s3 = new S3Client({ region });

const rekognition = new RekognitionClient({ region });
const bucket = process.env.AWS_S3_ASSETS_BUCKET!;

/** What the EventBridge handler (events.ts) needs. Same clients as the web routes. */
export const autoDeps = { db, s3, rekognition, bucket };

const app = express();
app.use(express.json());

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'asset-studio' }));

app.use(
  createVariantsRouter({
    db,
    s3,
    rekognition,
    bucket,
    sign: (Bucket, Key, expiresIn) => getSignedUrl(s3, new GetObjectCommand({ Bucket, Key }), { expiresIn }),
    auth: { tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! },
  })
);

app.use(createPlanRouter({ auth: { tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! } }));

export default app;
