import { Router } from 'express';
import { S3Client, PutObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { verifyToken } from '@frys/auth-middleware';
import type { MediaUploadedAnonymousEvent, MediaUploadedAuthenticatedEvent } from '@frys/event-schemas';
import { db } from '../db/client.js';
import { randomUUID } from 'crypto';
import { validateFile, safeFileName, isUuid, MAX_FILES_PER_SESSION } from '../validation.js';
import { sha256OfObject } from '@frys/media-meta';
import { findSameBytes, type SameBytes } from '../duplicates.js';
import { identityRequired } from '../settings.js';
import { normalizeEmail, normalizeName, verifyContactToken } from '../identity.js';
import { requireWebhookSecret, validateInboundKey, type InboundChannel } from '../webhook.js';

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
// Optional auth: a valid token with a team role links the session to the user and
// skips moderation. Any other token, or none, makes an anonymous (moderated) session.
uploadsRouter.post('/', async (req, res) => {
  const teamUser = await optionalUser(req);
  const userId = teamUser?.oid;

  // Browser sessions only; email and SMS sessions are created by their webhooks.
  const source = 'web';
  const { metadata: clientMetadata = {}, verified_token, name, moderate } = req.body ?? {};

  // Who sent it. Team members (token with a role) are known already. Everyone else must
  // show a verified contact token and give a name, once REQUIRE_VERIFIED_CONTACT is on.
  // Before that, the old anonymous flow keeps working so the rollout never breaks it.
  const metadata: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(clientMetadata && typeof clientMetadata === 'object' ? clientMetadata : {})) {
    if (!k.startsWith('uploader_') && k !== 'moderate') metadata[k] = v; // callers cannot forge the uploader fields or the moderate flag
  }
  if (teamUser) {
    // Signed-in staff are recorded the same way, from their Microsoft account.
    const staffName = normalizeName(teamUser.name);
    const staffEmail = normalizeEmail(teamUser.email);
    // Opt in: a team member can send files to Moderation instead of straight to the Library.
    // Only `true` counts; the default for every existing caller is unchanged.
    if (moderate === true) metadata.moderate = true;
    if (staffName) metadata.uploader_name = staffName;
    if (staffEmail) {
      metadata.uploader_contact_kind = 'email';
      metadata.uploader_contact = staffEmail;
    }
  } else {
    const claims = verifyContactToken(process.env.UPLOAD_IDENTITY_SECRET ?? '', verified_token);
    const who = normalizeName(name);
    if (claims && who) {
      metadata.uploader_name = who;
      metadata.uploader_contact_kind = claims.k;
      metadata.uploader_contact = claims.c;
    } else if (await identityRequired()) {
      return res.status(401).json({
        code: claims ? 'NAME_REQUIRED' : 'VERIFY_REQUIRED',
        message: claims ? 'Enter your name to upload.' : 'Verify your email to upload.',
      });
    }
  }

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
  if (!isUuid(req.params.id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Upload session not found' });
  const { rows } = await db.query('SELECT * FROM upload_sessions WHERE id = $1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Upload session not found' });
  res.json(rows[0]);
});

// GET /uploads/:id/files — list files in a session
uploadsRouter.get('/:id/files', async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Upload session not found' });
  // Verify session exists
  const { rows: sessions } = await db.query('SELECT id FROM upload_sessions WHERE id = $1', [req.params.id]);
  if (!sessions[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Upload session not found' });

  const { rows } = await db.query(
    'SELECT * FROM uploaded_files WHERE session_id = $1 ORDER BY created_at ASC',
    [req.params.id]
  );
  res.json({ data: rows, total: rows.length });
});

// ---------------------------------------------------------------------------
// File upload: the browser sends bytes straight to S3, never through this API.
//   1. POST /uploads/:id/files                   -> signed PUT URL
//   2. browser PUTs the file to that URL
//   3. POST /uploads/:id/files/:fileId/complete  -> verify, then fire the event
// ---------------------------------------------------------------------------

const PRESIGN_SECONDS = 15 * 60;

// Roles that may skip moderation. Being in our Microsoft tenant is not enough:
// guests and anyone without an app role are treated like the public.
const TEAM_ROLES = ['admin', 'marketing_manager', 'volunteer'];

// Returns the user's oid only for a valid token that carries a team role.
// Anything else returns undefined, which means "treat as anonymous".
async function optionalUser(req: any) {
  const header: string | undefined = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return undefined;
  try {
    const user = await verifyToken(header.slice(7), authConfig);
    return user.roles.some((r) => TEAM_ROLES.includes(r)) ? user : undefined;
  } catch {
    return undefined;
  }
}
const optionalUserId = async (req: any) => (await optionalUser(req))?.oid;

/** The uploader fields saved on the session, for the event. Nothing is invented when they are missing. */
function uploaderOf(session: { metadata?: unknown }) {
  const m = (typeof session.metadata === 'string' ? JSON.parse(session.metadata) : session.metadata ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof m.uploader_name === 'string') out.uploader_name = m.uploader_name;
  if (m.uploader_contact_kind === 'email' || m.uploader_contact_kind === 'phone') out.uploader_contact_kind = m.uploader_contact_kind;
  if (typeof m.uploader_contact === 'string') out.uploader_contact = m.uploader_contact;
  return out;
}

// Sessions that belong to a signed-in user skip moderation, so only that user
// may add files to them. Otherwise anyone holding the session id could slip
// unmoderated files in.
async function loadSessionForUpload(req: any, res: any) {
  if (!isUuid(req.params.id)) {
    res.status(404).json({ code: 'NOT_FOUND', message: 'Upload session not found' });
    return null;
  }
  const { rows } = await db.query('SELECT * FROM upload_sessions WHERE id = $1', [req.params.id]);
  const session = rows[0];
  if (!session) {
    res.status(404).json({ code: 'NOT_FOUND', message: 'Upload session not found' });
    return null;
  }
  if (session.status !== 'open' || new Date(session.expires_at) < new Date()) {
    res.status(410).json({ code: 'SESSION_CLOSED', message: 'This upload session has expired. Start a new one.' });
    return null;
  }
  if (session.user_id) {
    const userId = await optionalUserId(req);
    if (!userId) {
      res.status(401).json({ code: 'UNAUTHORIZED', message: 'Sign in to add files to this session' });
      return null;
    }
    if (userId !== session.user_id) {
      res.status(403).json({ code: 'FORBIDDEN', message: 'This session belongs to another user' });
      return null;
    }
  }
  return session;
}

/** True when the files of this session wait in Moderation: anonymous sessions, and team sessions that opted in. */
function isModerated(session: { user_id: string | null; metadata?: unknown }): boolean {
  if (!session.user_id) return true;
  const m = (typeof session.metadata === 'string' ? JSON.parse(session.metadata) : session.metadata ?? {}) as Record<string, unknown>;
  return m.moderate === true;
}

function bucketFor(session: { user_id: string | null; metadata?: unknown }): string {
  return isModerated(session) ? process.env.AWS_S3_QUARANTINE_BUCKET! : process.env.AWS_S3_STAGING_BUCKET!;
}

// POST /uploads/:id/files — register a file and get a signed upload URL
uploadsRouter.post('/:id/files', async (req, res) => {
  try {
    const session = await loadSessionForUpload(req, res);
    if (!session) return;

    const { name, mime_type, size_bytes } = req.body ?? {};
    const check = validateFile(mime_type, size_bytes);
    if (!check.ok) return res.status(check.status).json({ code: check.code, message: check.message });

    const { rows: counts } = await db.query('SELECT COUNT(*)::int AS n FROM uploaded_files WHERE session_id = $1', [session.id]);
    if (counts[0].n >= MAX_FILES_PER_SESSION) {
      return res.status(429).json({ code: 'TOO_MANY_FILES', message: `Up to ${MAX_FILES_PER_SESSION} files per upload. Start a new one.` });
    }

    const mime = String(mime_type).toLowerCase();
    const fileId = randomUUID();
    const key = `uploads/${session.id}/${fileId}/${safeFileName(name)}`;

    await db.query(
      `INSERT INTO uploaded_files (id, session_id, original_name, mime_type, size_bytes, storage_key, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'uploading')`,
      [fileId, session.id, safeFileName(name), mime, size_bytes, key]
    );

    // ContentType and ContentLength are signed, so the PUT must match what was declared.
    const uploadUrl = await getSignedUrl(
      s3,
      new PutObjectCommand({ Bucket: bucketFor(session), Key: key, ContentType: mime, ContentLength: size_bytes }),
      { expiresIn: PRESIGN_SECONDS }
    );

    res.status(201).json({
      file_id: fileId,
      upload_url: uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': mime },
      expires_in: PRESIGN_SECONDS,
    });
  } catch (err) {
    console.error('create file upload failed', err);
    res.status(500).json({ code: 'INTERNAL', message: 'Could not start the upload' });
  }
});

// POST /uploads/:id/files/:fileId/complete — confirm the file landed, announce it
uploadsRouter.post('/:id/files/:fileId/complete', async (req, res) => {
  try {
    const session = await loadSessionForUpload(req, res);
    if (!session) return;
    if (!isUuid(req.params.fileId)) return res.status(404).json({ code: 'NOT_FOUND', message: 'File not found' });

    const { rows } = await db.query('SELECT * FROM uploaded_files WHERE id = $1 AND session_id = $2', [req.params.fileId, session.id]);
    const file = rows[0];
    if (!file) return res.status(404).json({ code: 'NOT_FOUND', message: 'File not found' });
    if (file.status === 'complete') return res.json(file); // safe to call twice; no second event

    const bucket = bucketFor(session);
    let received: number | undefined;
    try {
      received = (await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: file.storage_key }))).ContentLength;
    } catch {
      return res.status(409).json({ code: 'NOT_RECEIVED', message: 'The file has not finished uploading' });
    }
    if (received !== Number(file.size_bytes)) {
      await db.query("UPDATE uploaded_files SET status = 'failed' WHERE id = $1", [file.id]);
      return res.status(409).json({ code: 'SIZE_MISMATCH', message: 'The uploaded file is incomplete. Please try again.' });
    }

    // SHA-256 of the bytes, read from S3 here. A failure must never block an upload: the file just goes on without a hash.
    let sha256: string | null = null;
    // Photos only (50 MB at most). A video can be 2 GB, too slow for this request. shortcut: no video duplicates, add a worker if the owner asks.
    try {
      if (String(file.mime_type).startsWith('image/')) sha256 = await sha256OfObject(s3, bucket, file.storage_key);
    } catch (err) {
      console.error('hash failed, continuing without it', err);
    }
    // A failed lookup (missing grant, database hiccup) must not fail the upload: it goes on as a normal, new upload.
    let same: SameBytes | null = null;
    if (sha256) {
      try {
        same = await findSameBytes(db, sha256);
      } catch (err) {
        console.error('same-bytes lookup failed, continuing as a new upload', err);
      }
    }

    // Only the request that flips uploading -> complete publishes the event.
    const { rows: updated } = await db.query(
      `UPDATE uploaded_files SET status = 'complete', completed_at = NOW(), content_sha256 = $2, duplicate_of_asset_id = $3
       WHERE id = $1 AND status = 'uploading' RETURNING *`,
      [file.id, sha256, same?.kind === 'asset' ? same.assetId : null]
    );
    if (!updated[0]) return res.json(file);

    // Same bytes as a Library photo or one waiting in Moderation: no second asset. The uploader is told, kindly.
    // Same bytes as a file that was turned down automatically: no event, and the uploader is told so (rejected_before), not given a fake success.
    // The Library photo's id is never sent to the uploader: the row is sent without duplicate_of_asset_id.
    // The file stays where it is. Nothing is deleted.
    if (same) {
      const { duplicate_of_asset_id: _hidden, ...safe } = updated[0];
      return res.json(same.kind === 'banned' ? { ...safe, rejected_before: true } : { ...safe, already_have: true });
    }

    const detail = {
      file_id: file.id,
      session_id: session.id,
      storage_key: file.storage_key,
      mime_type: file.mime_type,
      size_bytes: Number(file.size_bytes),
      ...(sha256 ? { content_sha256: sha256 } : {}),
      ...uploaderOf(session),
    };
    if (!isModerated(session)) {
      await publishEvent({ source: 'frys.ingest', 'detail-type': 'media.uploaded.authenticated', detail: { ...detail, user_id: session.user_id } });
    } else {
      await publishEvent({ source: 'frys.ingest', 'detail-type': 'media.uploaded.anonymous', detail });
    }

    res.json(updated[0]);
  } catch (err) {
    console.error('complete file upload failed', err);
    res.status(500).json({ code: 'INTERNAL', message: 'Could not finish the upload' });
  }
});

// ---------------------------------------------------------------------------
// Webhooks: email and SMS providers call these. Machine to machine, so they
// need the shared secret (X-Webhook-Secret) instead of a user token.
//
// The provider first drops each file in the quarantine bucket under
// inbound/<channel>/..., then tells us the key. We never trust the caller's
// size or type: we read them from S3.
// ---------------------------------------------------------------------------

type InboundItem = { name?: unknown; mime_type?: unknown; s3_key?: unknown };
type Rejected = { s3_key: unknown; reason: string };

async function ingestInbound(channel: InboundChannel, metadata: Record<string, unknown>, items: InboundItem[]) {
  const bucket = process.env.AWS_S3_QUARANTINE_BUCKET!;
  const accepted: { name: string; mime: string; size: number; key: string }[] = [];
  const rejected: Rejected[] = [];

  for (const item of items.slice(0, MAX_FILES_PER_SESSION)) {
    const keyCheck = validateInboundKey(item.s3_key, channel);
    if (!keyCheck.ok) {
      rejected.push({ s3_key: item.s3_key, reason: keyCheck.reason });
      continue;
    }
    const key = item.s3_key as string;

    let head;
    try {
      head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    } catch {
      rejected.push({ s3_key: key, reason: 'No such file in the quarantine bucket' });
      continue;
    }

    const size = head.ContentLength ?? 0;
    const mime = String(item.mime_type ?? head.ContentType ?? '').toLowerCase();
    const check = validateFile(mime, size);
    if (!check.ok) {
      rejected.push({ s3_key: key, reason: check.message });
      continue;
    }

    const { rows: existing } = await db.query('SELECT 1 FROM uploaded_files WHERE storage_key = $1', [key]);
    if (existing.length > 0) {
      rejected.push({ s3_key: key, reason: 'Already ingested' });
      continue;
    }

    accepted.push({ name: safeFileName(item.name ?? key.split('/').pop()), mime, size, key });
  }

  if (accepted.length === 0) return { status: 400 as const, body: { code: 'NOTHING_ACCEPTED', message: 'No files were accepted', rejected } };

  const { rows: sessions } = await db.query(
    `INSERT INTO upload_sessions (source, metadata) VALUES ($1, $2) RETURNING *`,
    [channel, JSON.stringify(metadata)]
  );
  const session = sessions[0];

  const files: unknown[] = [];
  for (const a of accepted) {
    const { rows } = await db.query(
      `INSERT INTO uploaded_files (session_id, original_name, mime_type, size_bytes, storage_key, status, completed_at)
       VALUES ($1, $2, $3, $4, $5, 'complete', NOW())
       RETURNING *`,
      [session.id, a.name, a.mime, a.size, a.key]
    );
    files.push(rows[0]);

    // Always the anonymous path: these files must be moderated.
    await publishEvent({
      source: 'frys.ingest',
      'detail-type': 'media.uploaded.anonymous',
      detail: { file_id: rows[0].id, session_id: session.id, storage_key: a.key, mime_type: a.mime, size_bytes: a.size },
    } satisfies MediaUploadedAnonymousEvent);
  }

  return { status: 201 as const, body: { session, files, rejected } };
}

const text = (v: unknown) => (typeof v === 'string' ? v.slice(0, 200) : undefined);

// POST /uploads/email-ingest
// Body: { from, subject, attachments: [{ name, mime_type?, s3_key }] }
uploadsRouter.post('/email-ingest', requireWebhookSecret(), async (req, res) => {
  try {
    const { from, subject, attachments } = req.body ?? {};
    if (!Array.isArray(attachments) || attachments.length === 0) {
      return res.status(400).json({ code: 'BAD_REQUEST', message: 'attachments array required' });
    }
    const result = await ingestInbound('email', { from: text(from), subject: text(subject) }, attachments);
    res.status(result.status).json(result.body);
  } catch (err) {
    console.error('email ingest failed', err);
    res.status(500).json({ code: 'INTERNAL', message: 'Could not ingest the email' });
  }
});

// POST /uploads/sms-ingest
// Body: { from, media_url?, mime_type?, s3_key }
uploadsRouter.post('/sms-ingest', requireWebhookSecret(), async (req, res) => {
  try {
    const { from, media_url, mime_type, s3_key } = req.body ?? {};
    const result = await ingestInbound('sms', { from: text(from), media_url: text(media_url) }, [{ name: 'sms-media', mime_type, s3_key }]);
    res.status(result.status).json(result.body);
  } catch (err) {
    console.error('sms ingest failed', err);
    res.status(500).json({ code: 'INTERNAL', message: 'Could not ingest the message' });
  }
});
