// The Express app, without a server. index.ts runs it locally or in a container;
// api.ts runs it on AWS Lambda.
import express from 'express';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { RekognitionClient } from '@aws-sdk/client-rekognition';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { db } from './db/client.js';
import { createReelsRouter } from './routes/reels.js';
import { createVariantsRouter } from './routes/variants.js';
import { createPlanRouter } from './routes/plan.js';
import { createFacesRouter } from './routes/faces.js';
import { createFaceGroupsRouter } from './routes/face-groups.js';
import { createPickerRouter } from './routes/picker.js';
import { createReelDraftsRouter } from './routes/reel-drafts.js';
import { createCreativesRouter } from './routes/creatives.js';
import { CREATIVE_EVENT } from './creative-render/jobs.js';

const region = process.env.AWS_REGION;
const s3 = new S3Client({ region });

const rekognition = new RekognitionClient({ region });
const bucket = process.env.AWS_S3_ASSETS_BUCKET!;

/** What the EventBridge handler (events.ts) needs. Same clients as the web routes. */
export const autoDeps = { db, s3, rekognition, bucket };

const app = express();
// A Reel draft is bigger than the 100 KB default; the parser that runs first wins, so this one comes before the general one.
app.use('/reel-drafts', express.json({ limit: '1mb' }));
app.use(express.json());

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'asset-studio' }));

const sign = (Bucket: string, Key: string, expiresIn: number) => getSignedUrl(s3, new GetObjectCommand({ Bucket, Key }), { expiresIn });
const auth = { tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! };

app.use(createVariantsRouter({ db, s3, rekognition, bucket, sign, auth }));
app.use(createFacesRouter({ db, s3, rekognition, bucket, sign, auth }));
app.use(createFaceGroupsRouter({ db, s3, rekognition, bucket, sign, auth }));
app.use(createPickerRouter({ db, s3, rekognition, bucket, sign, auth }));
app.use(createReelDraftsRouter({ db, bucket, sign, auth }));
// No consent checker is wired yet, so every creative stays consent_unknown and its variants stay blocked (fail closed).
const events = new EventBridgeClient({ region });
app.use(
  createCreativesRouter({
    db,
    bucket,
    sign,
    auth,
    // PutEvents takes 10 entries at most. The queue and the Lambda cap how many run at once (infra/terraform/creatives.tf).
    requestRender: async (jobs) => {
      for (let i = 0; i < jobs.length; i += 10) {
        const out = await events.send(
          new PutEventsCommand({
            Entries: jobs.slice(i, i + 10).map((j) => ({ Source: 'frys.asset-studio', DetailType: CREATIVE_EVENT, Detail: JSON.stringify(j), EventBusName: process.env.AWS_EVENTBRIDGE_BUS })),
          })
        );
        if (out.FailedEntryCount) throw new Error('EventBridge refused the event');
      }
    },
  })
);
app.use(
  createReelsRouter({
    db,
    s3,
    bucket,
    sign,
    auth,
    publish: async (renderId, opts) => {
      const out = await events.send(
        new PutEventsCommand({
          Entries: [{ Source: 'frys.asset-studio', DetailType: 'studio.reel.requested', Detail: JSON.stringify({ render_id: renderId, ...(opts?.preview ? { preview: true } : {}) }), EventBusName: process.env.AWS_EVENTBRIDGE_BUS }],
        })
      );
      // PutEvents answers 200 even when an entry is refused.
      if (out.FailedEntryCount) throw new Error('EventBridge refused the event');
    },
  })
);

app.use(createPlanRouter({ auth: { tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! } }));

export default app;
