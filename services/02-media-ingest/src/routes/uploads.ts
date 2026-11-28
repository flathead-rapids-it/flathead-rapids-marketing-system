import { Router } from 'express';
import { S3Client } from '@aws-sdk/client-s3';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { requireAuth } from '@frys/auth-middleware';
import type { MediaUploadedAnonymousEvent, MediaUploadedAuthenticatedEvent } from '@frys/event-schemas';
import { db } from '../db/client.js';
import { randomUUID } from 'crypto';

export const uploadsRouter = Router();

const s3 = new S3Client({ region: process.env.AWS_REGION });
const eb = new EventBridgeClient({ region: process.env.AWS_REGION });

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

// Helper: publish an EventBridge event
async function publishEvent(
  event: MediaUploadedAnonymousEvent | MediaUploadedAuthenticatedEvent
): Promise<void> {
  await eb.send(
    new PutEventsCommand({
      Entries: [
        {
          Source: event.source,
          DetailType: event['detail-type'],
          Detail: JSON.stringify(event.detail),
          EventBusName: process.env.AWS_EVENTBRIDGE_BUS,
        },
      ],
    })
  );
}

// POST /uploads — create a new upload session
// Optional auth: if a bearer token is present, session is linked to the user
uploadsRouter.post('/', async (req, res) => {
  const authHeader = req.headers.authorization;
  let userId: string | undefined;

  if (authHeader?.startsWith('Bearer ')) {
    // Try to validate; if it fails we still allow anonymous
    try {
      const { verifyToken } = await import('@frys/auth-middleware');
      const user = await verifyToken(authHeader.slice(7), authConfig);
      userId = user.sub;
    } catch {
      // anonymous fallback
    }
  }

  const { source = 'web', metadata = {} } = req.body ?? {};

  const { rows } = await db.query(
    `INSERT INTO upload_sessions (user_id, source, metadata)
     VALUES ($1, $2, $3)
     RETURNING *`,
    [userId ?? null, source, JSON.stringify(metadata)]
  );

  res.status(201).json(rows[0]);
});

// GET /uploads/:id — get session by ID
uploadsRouter.get('/:id', async (req, res) => {
  const { rows } = await db.query('SELECT * FROM upload_sessions WHERE id = $1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Upload session not found' });
  res.json(rows[0]);
});

// GET /uploads/:id/files — list files in a session
uploadsRouter.get('/:id/files', async (req, res) => {
  // Verify session exists
  const { rows: sessions } = await db.query('SELECT id FROM upload_sessions WHERE id = $1', [req.params.id]);
  if (!sessions[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Upload session not found' });

  const { rows } = await db.query(
    'SELECT * FROM uploaded_files WHERE session_id = $1 ORDER BY created_at ASC',
    [req.params.id]
  );
  res.json({ data: rows, total: rows.length });
});

// POST /uploads/email-ingest — webhook: receive a file from email parser
// Expects multipart or JSON body with { session_id?, from, subject, attachments: [{name, mime_type, size_bytes, s3_key}] }
uploadsRouter.post('/email-ingest', async (req, res) => {
  const { from, subject, attachments = [] } = req.body ?? {};
  if (!Array.isArray(attachments) || attachments.length === 0) {
    return res.status(400).json({ code: 'BAD_REQUEST', message: 'attachments array required' });
  }

  // Create a session for this email ingest
  const { rows: sessions } = await db.query(
    `INSERT INTO upload_sessions (source, metadata)
     VALUES ('email', $1)
     RETURNING *`,
    [JSON.stringify({ from, subject })]
  );
  const session = sessions[0];

  const inserted: any[] = [];
  for (const att of attachments) {
    const { name, mime_type, size_bytes, s3_key } = att;
    if (!s3_key) continue;

    const { rows } = await db.query(
      `INSERT INTO uploaded_files (session_id, original_name, mime_type, size_bytes, storage_key, status)
       VALUES ($1, $2, $3, $4, $5, 'complete')
       RETURNING *`,
      [session.id, name ?? 'attachment', mime_type ?? 'application/octet-stream', size_bytes ?? 0, s3_key]
    );
    inserted.push(rows[0]);

    await publishEvent({
      source: 'frys.ingest',
      'detail-type': 'media.uploaded.anonymous',
      detail: {
        file_id: rows[0].id,
        session_id: session.id,
        storage_key: s3_key,
        mime_type: mime_type ?? 'application/octet-stream',
        size_bytes: size_bytes ?? 0,
      },
    } satisfies MediaUploadedAnonymousEvent);
  }

  res.status(201).json({ session, files: inserted });
});

// POST /uploads/sms-ingest — webhook: receive a file from SMS/MMS gateway
// Expects JSON: { from, media_url, mime_type, size_bytes, s3_key }
uploadsRouter.post('/sms-ingest', async (req, res) => {
  const { from, media_url, mime_type = 'application/octet-stream', size_bytes = 0, s3_key } = req.body ?? {};
  if (!s3_key) {
    return res.status(400).json({ code: 'BAD_REQUEST', message: 's3_key required' });
  }

  const { rows: sessions } = await db.query(
    `INSERT INTO upload_sessions (source, metadata)
     VALUES ('sms', $1)
     RETURNING *`,
    [JSON.stringify({ from, media_url })]
  );
  const session = sessions[0];

  const { rows: files } = await db.query(
    `INSERT INTO uploaded_files (session_id, original_name, mime_type, size_bytes, storage_key, status)
     VALUES ($1, $2, $3, $4, $5, 'complete')
     RETURNING *`,
    [session.id, 'sms-media', mime_type, size_bytes, s3_key]
  );
  const file = files[0];

  await publishEvent({
    source: 'frys.ingest',
    'detail-type': 'media.uploaded.anonymous',
    detail: {
      file_id: file.id,
      session_id: session.id,
      storage_key: s3_key,
      mime_type,
      size_bytes,
    },
  } satisfies MediaUploadedAnonymousEvent);

  res.status(201).json({ session, file });
});
