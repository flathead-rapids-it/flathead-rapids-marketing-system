// Creative masters and their variants (ad creatives). V1 only stores, checks words and gates consent.
// It renders nothing, writes no file to S3 and calls no ad platform. A later slice fills the files.
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { Request, Response } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { SPEC_VERSION, getSlot } from '@frys/ad-specs';
import { recheckCopy } from '../creative-checks/index.js';
import { jobForSlotKind } from '../creative-render/jobs.js';
import type { Deps } from './variants.js';
import { COPY_FIELDS, MASTER_STATUSES, MEDIA_FIELDS, PLAIN_FIELDS, consentFrom, isUuid, masterProblems, startState } from '../creatives/master.js';

/** Seconds a file link works. */
export const CREATIVE_LINK_SECONDS = 900;
/** Most slots one request may ask for. */
export const MAX_SLOTS_PER_REQUEST = 40;
/** Most masters one list call returns. shortcut: no paging; add a cursor past ~200 masters. */
export const CREATIVE_LIST_LIMIT = 200;

/**
 * The consent answer for a master's assets: 'clear' or 'blocked'. Anything else, or an error, is read as 'unknown' (fail closed).
 * A real checker must look at consentInputFor(master, reelAssets).asset_ids (source, logo and asset_ids) and pass its answer through
 * consentForInput, so an empty set is 'unknown' and never 'clear'. Not wired yet.
 */
export type ConsentChecker = (master: any) => Promise<'clear' | 'blocked' | 'unknown'>;

export type CreativesDeps = Pick<Deps, 'db' | 'bucket' | 'sign' | 'auth'> & {
  /** Not wired yet: with none, every master stays 'unknown' and every variant stays blocked: consent_unknown. */
  checkConsent?: ConsentChecker;
  /** Queues render jobs (EventBridge 'studio.creative.requested'). With none, rows stay 'pending'. A throw is logged, never shown: asking again queues again. */
  requestRender?: (jobs: { job: string; variant_id: string }[]) => Promise<void>;
};

const bad = (res: Response, status: number, code: string, message: string, problems?: string[]) =>
  res.status(status).json(problems ? { code, message, problems } : { code, message });
const json = (v: unknown) => JSON.stringify(v);

const MASTER_COLS = `id, objective_id, name, kind, media_version, copy_version, source, source_version, focal, logo_asset_id, overlays, copy,
  audio_policy, audio_asset_id, asset_ids, ai_generated_assets, consent_state, consent_verified_at, status, created_by, created_at, updated_at`;
const VARIANT_COLS = `id, master_id, media_version, copy_version, slot_id, spec_version, spec_hash, status, blocked_reason, stale_reason, render_tier, profile,
  storage_key, poster_key, width, height, duration_ms, size_bytes, copy_used, crop, checks, platform_refs, error, created_at, updated_at`;
const JSON_FIELDS = new Set(['source', 'focal', 'overlays', 'copy', 'asset_ids']);

/**
 * Routes (all need the marketing_manager role; OPTIONS answers 204 before any sign-in):
 *   GET    /creatives                          masters, newest first (?objective_id=, ?status=)
 *   POST   /creatives                          make a master -> 201
 *   GET    /creatives/:id                      {master, variants}
 *   PATCH  /creatives/:id                      edit; media edits bump media_version, copy edits bump copy_version
 *   POST   /creatives/:id/consent-check        run the consent check; fail closed
 *   GET    /creatives/:id/variants             variants (?current=1 hides stale rows)
 *   POST   /creatives/:id/variants             {slot_ids[]} make or find one variant row per slot -> 201
 *   GET    /creatives/:id/variants/:variantId  one variant with a file link when a file exists
 */
export function createCreativesRouter(d: CreativesDeps): Router {
  const router = Router();
  const team = requireAuth(d.auth, 'marketing_manager');

  // A browser preflight carries no sign-in: answer it before any auth, so it can never be a 401.
  router.options(['/creatives', '/creatives/:id', '/creatives/:id/consent-check', '/creatives/:id/variants', '/creatives/:id/variants/:variantId'], (_req, res) => res.sendStatus(204));

  const wrap = (fn: (req: any, res: Response) => Promise<unknown>) => (req: Request, res: Response) =>
    fn(req, res).catch((err) => {
      console.error('studio creatives error', { path: req.path, err: String(err) });
      if (!res.headersSent) bad(res, 500, 'INTERNAL', 'Could not reach the creatives');
    });

  const loadMaster = async (id: string) => {
    if (!isUuid(id)) return null;
    const { rows } = await d.db.query(`SELECT ${MASTER_COLS} FROM creative_masters WHERE id = $1`, [id]);
    return rows[0] ?? null;
  };
  const loadVariants = async (id: string, currentOnly: boolean) =>
    (await d.db.query(`SELECT ${VARIANT_COLS} FROM creative_variants WHERE master_id = $1${currentOnly ? ' AND stale_reason IS NULL' : ''} ORDER BY slot_id, media_version DESC, created_at DESC`, [id])).rows;

  /** Queues the pending, current rows that have a renderer. Never throws: the row stays 'pending' and a later request queues it again. */
  const queue = async (rows: any[]) => {
    if (!d.requestRender) return;
    const jobs = rows
      .filter((v) => v.status === 'pending' && !v.stale_reason)
      .flatMap((v) => {
        const kind = getSlot(v.slot_id)?.kind;
        const job = kind ? jobForSlotKind(kind) : null;
        return job ? [{ job, variant_id: v.id as string }] : [];
      });
    if (!jobs.length) return;
    try {
      await d.requestRender(jobs);
    } catch (err) {
      console.error('studio creatives: could not queue renders', { count: jobs.length, err: String(err) });
    }
  };

  router.get('/creatives', team, wrap(async (req, res) => {
    const where: string[] = [];
    const p: unknown[] = [];
    if (req.query.objective_id !== undefined) {
      if (!isUuid(req.query.objective_id)) return bad(res, 400, 'BAD_REQUEST', 'objective_id must be a UUID');
      p.push(req.query.objective_id);
      where.push(`objective_id = $${p.length}`);
    }
    if (req.query.status !== undefined) {
      if (!(MASTER_STATUSES as readonly string[]).includes(String(req.query.status))) return bad(res, 400, 'BAD_REQUEST', 'unknown status');
      p.push(req.query.status);
      where.push(`status = $${p.length}`);
    }
    const { rows } = await d.db.query(`SELECT ${MASTER_COLS} FROM creative_masters ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT ${CREATIVE_LIST_LIMIT}`, p);
    res.json({ data: rows });
  }));

  router.post('/creatives', team, wrap(async (req, res) => {
    const b = req.body;
    const problems = masterProblems(b, false);
    if (problems.length) return bad(res, 400, 'BAD_REQUEST', 'The master is not valid', problems);
    const id = randomUUID();
    const { rows } = await d.db.query(
      `INSERT INTO creative_masters (id, objective_id, name, kind, source, source_version, focal, logo_asset_id, overlays, copy, audio_policy, audio_asset_id, asset_ids, ai_generated_assets, status, created_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, $8, $9::jsonb, $10::jsonb, $11, $12, $13::jsonb, $14, $15, $16)
       RETURNING ${MASTER_COLS}`,
      [id, b.objective_id ?? null, b.name.trim(), b.kind, json(b.source), b.source_version ?? null, b.focal ? json(b.focal) : null, b.logo_asset_id ?? null, json(b.overlays ?? []), json(b.copy ?? {}),
        b.audio_policy ?? 'none', b.audio_asset_id ?? null, b.asset_ids ? json(b.asset_ids) : null, b.ai_generated_assets ?? false, b.status ?? 'draft', req.user?.oid ?? 'unknown']
    );
    res.status(201).json({ data: rows[0] });
  }));

  router.get('/creatives/:id', team, wrap(async (req, res) => {
    const m = await loadMaster(req.params.id);
    if (!m) return bad(res, 404, 'NOT_FOUND', 'Creative not found');
    res.json({ data: { master: m, variants: await loadVariants(m.id, false) } });
  }));

  router.patch('/creatives/:id', team, wrap(async (req, res) => {
    const m = await loadMaster(req.params.id);
    if (!m) return bad(res, 404, 'NOT_FOUND', 'Creative not found');
    const b = req.body;
    const problems = masterProblems(b, true, m.kind);
    if (problems.length) return bad(res, 400, 'BAD_REQUEST', 'The change is not valid', problems);
    // A field counts as changed only when its value differs, so re-sending the same body bumps nothing.
    const changed = (k: string) => b[k] !== undefined && json(b[k] ?? null) !== json(m[k] ?? null);
    const mediaChanged = MEDIA_FIELDS.some(changed);
    const copyChanged = COPY_FIELDS.some(changed);
    const sets: string[] = [];
    const p: unknown[] = [];
    for (const k of [...MEDIA_FIELDS, ...COPY_FIELDS, ...PLAIN_FIELDS]) {
      if (b[k] === undefined || !changed(k)) continue;
      p.push(JSON_FIELDS.has(k) && b[k] !== null ? json(b[k]) : k === 'name' ? String(b[k]).trim() : b[k]);
      sets.push(`${k} = $${p.length}${JSON_FIELDS.has(k) ? '::jsonb' : ''}`);
    }
    if (!sets.length) return res.json({ data: m });
    if (mediaChanged) sets.push('media_version = media_version + 1', `consent_state = 'unknown'`, 'consent_verified_at = NULL');
    if (copyChanged) sets.push('copy_version = copy_version + 1');
    p.push(m.id);
    const { rows } = await d.db.query(`UPDATE creative_masters SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${p.length} RETURNING ${MASTER_COLS}`, p);
    // Files made for the old pixels or words are marked, never deleted: an approved plan keeps pointing at bytes that cannot change.
    if (mediaChanged) await d.db.query(`UPDATE creative_variants SET stale_reason = 'media_changed', updated_at = NOW() WHERE master_id = $1 AND stale_reason IS NULL`, [m.id]);
    else if (copyChanged) await d.db.query(`UPDATE creative_variants SET stale_reason = 'copy_changed', updated_at = NOW() WHERE master_id = $1 AND stale_reason IS NULL`, [m.id]);
    res.json({ data: rows[0] });
  }));

  router.post('/creatives/:id/consent-check', team, wrap(async (req, res) => {
    const m = await loadMaster(req.params.id);
    if (!m) return bad(res, 404, 'NOT_FOUND', 'Creative not found');
    let answer: unknown = 'unknown';
    try {
      if (d.checkConsent) answer = await d.checkConsent(m);
    } catch (err) {
      console.error('studio creatives consent check failed', { id: m.id, err: String(err) }); // fail closed
    }
    const state = consentFrom(answer);
    const { rows } = await d.db.query(`UPDATE creative_masters SET consent_state = $1, consent_verified_at = NOW(), updated_at = NOW() WHERE id = $2 RETURNING ${MASTER_COLS}`, [state, m.id]);
    // Move variants that were waiting on consent (or are now under it).
    const { status, blocked_reason } = startState(state);
    if (status === 'pending') {
      await d.db.query(`UPDATE creative_variants SET status = 'pending', blocked_reason = NULL, updated_at = NOW() WHERE master_id = $1 AND status = 'blocked' AND stale_reason IS NULL AND blocked_reason IN ('consent_unknown', 'consent_blocked')`, [m.id]);
      await queue(await loadVariants(m.id, true));
    } else {
      await d.db.query(`UPDATE creative_variants SET status = 'blocked', blocked_reason = $2, updated_at = NOW() WHERE master_id = $1 AND stale_reason IS NULL AND status IN ('pending', 'rendering', 'blocked', 'rendered', 'valid', 'valid_unverified', 'invalid', 'needs_upload')`, [m.id, blocked_reason]);
    }
    res.json({ data: rows[0] });
  }));

  router.get('/creatives/:id/variants', team, wrap(async (req, res) => {
    const m = await loadMaster(req.params.id);
    if (!m) return bad(res, 404, 'NOT_FOUND', 'Creative not found');
    res.json({ data: await loadVariants(m.id, req.query.current === '1') });
  }));

  router.post('/creatives/:id/variants', team, wrap(async (req, res) => {
    const m = await loadMaster(req.params.id);
    if (!m) return bad(res, 404, 'NOT_FOUND', 'Creative not found');
    const ids = req.body?.slot_ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_SLOTS_PER_REQUEST || !ids.every((s) => typeof s === 'string')) {
      return bad(res, 400, 'BAD_REQUEST', `slot_ids must be 1 to ${MAX_SLOTS_PER_REQUEST} slot ids`);
    }
    const slots = [...new Set<string>(ids)].map((id) => ({ id, slot: getSlot(id) }));
    const unknown = slots.filter((s) => !s.slot).map((s) => s.id);
    if (unknown.length) return bad(res, 400, 'UNKNOWN_SLOT', 'Unknown slot id', unknown.map((u) => `unknown slot ${u}`));
    const start = startState(m.consent_state);
    const out: any[] = [];
    for (const { id, slot } of slots) {
      const hash = slot!.spec_hash;
      // Rows of this slot made for other pixels or another rule set are no longer current. The old row stays, marked.
      await d.db.query(`UPDATE creative_variants SET stale_reason = 'spec_changed', updated_at = NOW() WHERE master_id = $1 AND slot_id = $2 AND spec_hash <> $3 AND stale_reason IS NULL`, [m.id, id, hash]);
      await d.db.query(`UPDATE creative_variants SET stale_reason = 'media_changed', updated_at = NOW() WHERE master_id = $1 AND slot_id = $2 AND media_version <> $3 AND stale_reason IS NULL`, [m.id, id, m.media_version]);
      await d.db.query(
        `INSERT INTO creative_variants (id, master_id, media_version, copy_version, slot_id, spec_version, spec_hash, status, blocked_reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
        [randomUUID(), m.id, m.media_version, m.copy_version, id, SPEC_VERSION, hash, start.status, start.blocked_reason]
      );
      // Same pixels, new words: check the words again and rewrite the row's checks and status. Never re-render (H1).
      await recheckCopy(d.db, m, slot!);
      // A failed render is tried again when the slot is asked for again (never while consent is not clear).
      if (start.status === 'pending') await d.db.query(`UPDATE creative_variants SET status = 'pending', error = NULL, updated_at = NOW() WHERE master_id = $1 AND slot_id = $2 AND spec_hash = $3 AND media_version = $4 AND status = 'failed' AND stale_reason IS NULL`, [m.id, id, hash, m.media_version]);
      const { rows } = await d.db.query(`SELECT ${VARIANT_COLS} FROM creative_variants WHERE master_id = $1 AND slot_id = $2 AND spec_hash = $3 AND media_version = $4`, [m.id, id, hash, m.media_version]);
      if (rows[0]) out.push(rows[0]);
    }
    await queue(out);
    res.status(201).json({ data: out });
  }));

  router.get('/creatives/:id/variants/:variantId', team, wrap(async (req, res) => {
    if (!isUuid(req.params.id) || !isUuid(req.params.variantId)) return bad(res, 404, 'NOT_FOUND', 'Variant not found');
    const { rows } = await d.db.query(`SELECT ${VARIANT_COLS} FROM creative_variants WHERE id = $1 AND master_id = $2`, [req.params.variantId, req.params.id]);
    const v = rows[0];
    if (!v) return bad(res, 404, 'NOT_FOUND', 'Variant not found');
    // M7: a consent-blocked file is not played back, even though the row still names it.
    const link = (k: string | null) => (k && v.status !== 'blocked' ? d.sign(d.bucket, k, CREATIVE_LINK_SECONDS) : Promise.resolve(null));
    res.json({ data: { ...v, url: await link(v.storage_key), poster_url: await link(v.poster_key) } });
  }));

  return router;
}
