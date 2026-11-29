import { Router } from 'express';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { requireAuth } from '@frys/auth-middleware';
import type {
  ConsentGrantedEvent,
  ConsentRevokedEvent,
} from '@frys/event-schemas';
import { InvalidListError, jsonList } from '@frys/db';
import { db } from '../db/client.js';

export const consentRouter = Router();

// What kinds of use a consent covers, for example ["website", "social", "print"].
const USES_RULES = { label: 'allowed_uses', max: 20, maxLength: 50 } as const;

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

const eb = new EventBridgeClient({ region: process.env.AWS_REGION });

async function publishEvent(event: ConsentGrantedEvent | ConsentRevokedEvent): Promise<void> {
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

// GET /consent — list all consent records
consentRouter.get('/', requireAuth(authConfig, 'marketing_manager'), async (_req, res) => {
  const { rows } = await db.query('SELECT * FROM consent_records ORDER BY created_at DESC');
  res.json({ data: rows, total: rows.length });
});

// GET /consent/:id — get a single consent record
consentRouter.get('/:id', requireAuth(authConfig, 'marketing_manager'), async (req, res) => {
  const { rows } = await db.query('SELECT * FROM consent_records WHERE id = $1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Consent record not found' });
  res.json(rows[0]);
});

// POST /consent — create a consent record and optionally fire event
consentRouter.post('/', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  const {
    player_id, form_version, granted, granted_at, expires_at,
    signature_url, allowed_uses = [],
  } = req.body ?? {};

  if (!player_id || !form_version || typeof granted !== 'boolean') {
    return res.status(400).json({ code: 'BAD_REQUEST', message: 'player_id, form_version, granted required' });
  }

  // Stored as JSONB, which accepts anything, so check the list before writing it.
  let allowedUsesJson: string;
  try {
    allowedUsesJson = jsonList(allowed_uses, USES_RULES);
  } catch (err) {
    if (err instanceof InvalidListError) return res.status(400).json({ code: 'BAD_REQUEST', message: err.message });
    throw err;
  }

  const { rows } = await db.query(
    `INSERT INTO consent_records
       (player_id, form_version, granted, granted_at, expires_at, signed_by, signature_url, allowed_uses)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [player_id, form_version, granted, granted_at ?? null, expires_at ?? null, req.user.oid, signature_url ?? null, allowedUsesJson]
  );
  const record = rows[0];

  // Emit consent event if granted
  if (granted) {
    await publishEvent({
      source: 'frys.consent',
      'detail-type': 'consent.granted',
      detail: { player_id, uses: JSON.parse(allowedUsesJson) as string[] },
    } satisfies ConsentGrantedEvent);
  }

  // Audit log
  await db.query(
    `INSERT INTO consent_audit_log (entity_type, entity_id, action, actor_id, diff)
     VALUES ('consent_record', $1, $2, $3, $4)`,
    [record.id, granted ? 'granted' : 'created', req.user.oid, JSON.stringify(record)]
  );

  res.status(201).json(record);
});

// PATCH /consent/:id — update a consent record (e.g. revoke)
consentRouter.patch('/:id', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  const { granted, expires_at, allowed_uses } = req.body ?? {};

  // Only checked when the caller is changing it. null means "leave as it is".
  let allowedUsesJson: string | null = null;
  if (allowed_uses !== undefined && allowed_uses !== null) {
    try {
      allowedUsesJson = jsonList(allowed_uses, USES_RULES);
    } catch (err) {
      if (err instanceof InvalidListError) return res.status(400).json({ code: 'BAD_REQUEST', message: err.message });
      throw err;
    }
  }

  const { rows: existing } = await db.query('SELECT * FROM consent_records WHERE id = $1', [req.params.id]);
  if (!existing[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Consent record not found' });

  const { rows } = await db.query(
    `UPDATE consent_records
     SET granted = COALESCE($1, granted),
         expires_at = COALESCE($2, expires_at),
         allowed_uses = COALESCE($3, allowed_uses),
         updated_at = NOW()
     WHERE id = $4
     RETURNING *`,
    [granted ?? null, expires_at ?? null, allowedUsesJson, req.params.id]
  );
  const updated = rows[0];

  // Detect revocation
  if (typeof granted === 'boolean' && !granted && existing[0].granted) {
    await publishEvent({
      source: 'frys.consent',
      'detail-type': 'consent.revoked',
      detail: { player_id: existing[0].player_id, uses: existing[0].allowed_uses },
    } satisfies ConsentRevokedEvent);
  }

  await db.query(
    `INSERT INTO consent_audit_log (entity_type, entity_id, action, actor_id, diff)
     VALUES ('consent_record', $1, 'updated', $2, $3)`,
    [req.params.id, req.user.oid, JSON.stringify(req.body)]
  );

  res.json(updated);
});

// DELETE /consent/:id
consentRouter.delete('/:id', requireAuth(authConfig, 'admin'), async (req: any, res) => {
  const { rows: existing } = await db.query('SELECT player_id, allowed_uses, granted FROM consent_records WHERE id = $1', [req.params.id]);
  if (!existing[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Consent record not found' });

  await db.query('DELETE FROM consent_records WHERE id = $1', [req.params.id]);

  if (existing[0].granted) {
    await publishEvent({
      source: 'frys.consent',
      'detail-type': 'consent.revoked',
      detail: { player_id: existing[0].player_id, uses: existing[0].allowed_uses },
    } satisfies ConsentRevokedEvent);
  }

  await db.query(
    `INSERT INTO consent_audit_log (entity_type, entity_id, action, actor_id, diff)
     VALUES ('consent_record', $1, 'deleted', $2, $3)`,
    [req.params.id, req.user.oid, JSON.stringify({})]
  );

  res.status(204).send();
});
