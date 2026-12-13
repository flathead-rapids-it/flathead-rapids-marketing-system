// Email layouts (MJML) with immutable versions, starter layouts, and a preview that renders with sample data.
// A guaranteed (service message) layout cannot be used by content until an admin approves that version.
import { Router } from 'express';
import { actorOf, adminOnly, staff } from '../lib/auth.js';
import { getStore } from '../lib/db.js';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors.js';
import { h, paging } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { lintEmail } from '../lib/lint.js';
import { joinNames, type MergeValues } from '../lib/merge.js';
import { forRecipient, renderEmail, sampleContent } from '../lib/render.js';
import { lintLayout, parseContent, VERSION_COLS } from '../lib/templates.js';
import { inTransaction } from '../lib/tx.js';
import { bodyObject, bool, oneOf, onlyKeys, text } from '../lib/validate.js';
import { starterByKey, STARTERS } from '../templates/starters.js';

export const router = Router();

const KINDS = ['marketing', 'guaranteed'] as const;
const MAX_MJML = 90 * 1024;
const TEMPLATE_COLS = 'id, name, kind, starter_key, archived, current_version, created_by, created_at, updated_at';

function mjmlOf(v: unknown): string {
  if (typeof v !== 'string' || !v.trim()) throw badRequest('mjml is required');
  if (v.length > MAX_MJML) throw badRequest(`mjml is longer than ${MAX_MJML / 1024} KB`);
  return v;
}
function versionNo(v: unknown): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 100000) throw badRequest('Version must be a whole number from 1');
  return n;
}
const textOverride = (v: unknown) => (v === undefined || v === null || v === '' ? null : text(v, 'text_override', { max: 50000 }) ?? null);

router.get('/template-starters', staff(), h(async (_req, res) => {
  res.json({ data: STARTERS.map(({ mjml: _m, ...s }) => s) });
}));

router.get('/templates', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 100, 500);
  const where: string[] = [];
  const params: unknown[] = [];
  const kind = oneOf(typeof req.query.kind === 'string' ? req.query.kind : undefined, 'kind', KINDS);
  if (kind) { params.push(kind); where.push(`t.kind = $${params.length}`); }
  if (req.query.archived !== 'true') where.push('t.archived = FALSE');
  params.push(limit, offset);
  const { rows } = await getStore().query(
    `SELECT t.id, t.name, t.kind, t.starter_key, t.archived, t.current_version, t.created_at, t.updated_at, v.approved_by, v.approved_at, v.lint
     FROM mail_templates t LEFT JOIN mail_template_versions v ON v.template_id = t.id AND v.version = t.current_version
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.name, t.id LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  res.json({ data: rows, limit, offset });
}));

// POST /templates { name, starter_key } or { name, kind, mjml, text_override? }
router.post('/templates', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['name', 'kind', 'starter_key', 'mjml', 'text_override', 'note']);
  const name = text(b.name, 'name', { required: true, max: 120 })!;
  let kind = oneOf(b.kind, 'kind', KINDS);
  let mjml: string;
  let starterKey: string | null = null;
  if (b.starter_key !== undefined) {
    if (b.mjml !== undefined) throw badRequest('Send starter_key or mjml, not both');
    const s = typeof b.starter_key === 'string' ? starterByKey(b.starter_key) : undefined;
    if (!s) throw badRequest(`starter_key must be one of: ${STARTERS.map((x) => x.key).join(', ')}`);
    if (kind && kind !== s.kind) throw badRequest(`The ${s.key} starter is a ${s.kind} layout`);
    kind = s.kind;
    mjml = s.mjml;
    starterKey = s.key;
  } else {
    if (!kind) throw badRequest('kind is required (marketing, guaranteed)');
    mjml = mjmlOf(b.mjml);
  }
  const override = textOverride(b.text_override);
  const lint = await lintLayout(mjml, kind, override); // also proves the MJML compiles (400 MJML_INVALID if not)
  const actor = actorOf(req);
  const out = await inTransaction(getStore(), async (q) => {
    const { rows: t } = await q.query(
      `INSERT INTO mail_templates (name, kind, starter_key, current_version, created_by) VALUES ($1, $2, $3, 1, $4) RETURNING ${TEMPLATE_COLS}`, [name, kind, starterKey, actor]);
    const { rows: v } = await q.query(
      `INSERT INTO mail_template_versions (template_id, version, mjml, text_override, note, lint, created_by) VALUES ($1, 1, $2, $3, $4, $5, $6) RETURNING ${VERSION_COLS}`,
      [t[0].id, mjml, override, text(b.note, 'note', { max: 300 }) ?? null, JSON.stringify(lint), actor]);
    return { template: t[0], version: v[0] };
  });
  res.status(201).json({ data: out });
}));

router.get('/templates/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const { rows } = await getStore().query(`SELECT ${TEMPLATE_COLS} FROM mail_templates WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Template');
  const { rows: v } = await getStore().query(`SELECT ${VERSION_COLS} FROM mail_template_versions WHERE template_id = $1 AND version = $2`, [id, rows[0].current_version]);
  res.json({ data: { template: rows[0], version: v[0] ?? null } });
}));

router.patch('/templates/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['name', 'archived']);
  const name = text(b.name, 'name', { max: 120 });
  const archived = bool(b.archived, 'archived');
  if (name === undefined && archived === undefined) throw badRequest('Nothing to change');
  const { rows } = await getStore().query(
    `UPDATE mail_templates SET name = COALESCE($2, name), archived = COALESCE($3, archived), updated_at = NOW() WHERE id = $1 RETURNING ${TEMPLATE_COLS}`, [id, name ?? null, archived ?? null]);
  if (!rows[0]) throw notFound('Template');
  res.json({ data: rows[0] });
}));

router.get('/templates/:id/versions', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const { rows: t } = await getStore().query('SELECT id FROM mail_templates WHERE id = $1', [id]);
  if (!t[0]) throw notFound('Template');
  const { rows } = await getStore().query(`SELECT id, template_id, version, note, lint, approved_by, approved_at, created_by, created_at FROM mail_template_versions WHERE template_id = $1 ORDER BY version DESC`, [id]);
  res.json({ data: rows });
}));

router.get('/templates/:id/versions/:version', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const { rows } = await getStore().query(`SELECT ${VERSION_COLS} FROM mail_template_versions WHERE template_id = $1 AND version = $2`, [id, versionNo(req.params.version)]);
  if (!rows[0]) throw notFound('Template version');
  res.json({ data: rows[0] });
}));

// A new version is a new row. Old versions never change, so a send that used version 3 can always be shown as it was.
router.post('/templates/:id/versions', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['mjml', 'text_override', 'note']);
  const mjml = mjmlOf(b.mjml);
  const override = textOverride(b.text_override);
  const { rows: t } = await getStore().query('SELECT kind FROM mail_templates WHERE id = $1', [id]);
  if (!t[0]) throw notFound('Template');
  const lint = await lintLayout(mjml, t[0].kind, override);
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    const { rows } = await q.query('UPDATE mail_templates SET current_version = current_version + 1, updated_at = NOW() WHERE id = $1 RETURNING current_version', [id]);
    const { rows: v } = await q.query(
      `INSERT INTO mail_template_versions (template_id, version, mjml, text_override, note, lint, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${VERSION_COLS}`,
      [id, rows[0].current_version, mjml, override, text(b.note, 'note', { max: 300 }) ?? null, JSON.stringify(lint), actor]);
    return v[0];
  });
  res.status(201).json({ data: row });
}));

// Admin only. Only guaranteed layouts are approved: a marketing layout needs no approval.
router.post('/templates/:id/versions/:version/approve', adminOnly(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const n = versionNo(req.params.version);
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    const { rows } = await q.query(
      `SELECT v.id, v.approved_by, v.lint, t.kind FROM mail_template_versions v JOIN mail_templates t ON t.id = v.template_id WHERE v.template_id = $1 AND v.version = $2`, [id, n]);
    if (!rows[0]) throw notFound('Template version');
    if (rows[0].kind !== 'guaranteed') throw conflict('NOT_GUARANTEED', 'Only service-message layouts are approved');
    if (rows[0].approved_by) throw conflict('ALREADY_APPROVED', 'This version is already approved');
    if (rows[0].lint?.ok === false) throw unprocessable('LINT_ERRORS', 'This version has lint errors. Fix them in a new version first.');
    const { rows: out } = await q.query(`UPDATE mail_template_versions SET approved_by = $2, approved_at = NOW() WHERE id = $1 RETURNING ${VERSION_COLS}`, [rows[0].id, actor]);
    return out[0];
  });
  res.json({ data: row });
}));

// POST /templates/preview
//   { template_version_id | (mjml, kind), content?: {subject, preheader, slots, images?}, sample?: merge values, check_names?, fill? }
// Nothing is saved. `fill: false` returns the HTML with the merge tags still in it (what the send worker fills per recipient).
router.post('/templates/preview', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['template_version_id', 'mjml', 'kind', 'text_override', 'content', 'sample', 'fill']);
  let mjml: string;
  let kind: 'marketing' | 'guaranteed';
  let override: string | null;
  if (b.template_version_id !== undefined) {
    const vid = uuid(b.template_version_id, 'template_version_id');
    const { rows } = await getStore().query(
      'SELECT v.mjml, v.text_override, t.kind FROM mail_template_versions v JOIN mail_templates t ON t.id = v.template_id WHERE v.id = $1', [vid]);
    if (!rows[0]) throw unprocessable('UNKNOWN_TEMPLATE_VERSION', 'template_version_id does not exist');
    mjml = rows[0].mjml;
    kind = rows[0].kind;
    override = rows[0].text_override;
  } else {
    mjml = mjmlOf(b.mjml);
    kind = oneOf(b.kind, 'kind', KINDS, { required: true })!;
    override = textOverride(b.text_override);
  }
  const parsed = b.content === undefined ? { ...sampleContent(mjml), images: [], playerNames: [] } : parseContent(b.content);
  const fill = bool(b.fill, 'fill') ?? true;
  const r = await renderEmail(mjml, parsed, override);
  const lint = lintEmail({ kind, subject: parsed.subject, preheader: parsed.preheader, mjml: r.mjml, html: r.html, text: r.text, images: parsed.images, playerNames: parsed.playerNames });
  const values = sampleValues(b.sample);
  const mine = fill ? forRecipient(r, parsed.subject, values) : { html: r.html, text: r.text, subject: parsed.subject };
  res.json({ data: { ...mine, preheader: parsed.preheader, bytes: r.bytes, lint } });
}));

const SAMPLE_DEFAULT = { first_name: 'Riley', player_first_names: ['Joey'], coach_name: 'Coach Robin', unsubscribe_url: 'https://example.org/unsubscribe/sample' };

/** Sample merge values. A key that is sent as "" stays empty, so the fallback ({{first_name|there}}) can be previewed. */
function sampleValues(raw: unknown): MergeValues {
  const s = raw === undefined ? {} : bodyObject(raw);
  onlyKeys(s, ['first_name', 'player_first_names', 'coach_name', 'unsubscribe_url']);
  const pick = (k: keyof typeof SAMPLE_DEFAULT) => (s[k] === undefined ? SAMPLE_DEFAULT[k] : s[k]);
  const names = pick('player_first_names');
  const str = (v: unknown, name: string) => {
    if (typeof v !== 'string' || v.length > 200) throw badRequest(`sample.${name} must be text up to 200 characters`);
    return v;
  };
  const url = str(pick('unsubscribe_url'), 'unsubscribe_url');
  if (url && !/^https:\/\//i.test(url)) throw badRequest('sample.unsubscribe_url must start with https://');
  if (!(Array.isArray(names) ? names.every((n) => typeof n === 'string') : typeof names === 'string')) throw badRequest('sample.player_first_names must be a list of names');
  return {
    first_name: str(pick('first_name'), 'first_name'),
    player_first_names: Array.isArray(names) ? joinNames(names as string[]) : str(names, 'player_first_names'),
    coach_name: str(pick('coach_name'), 'coach_name'),
    unsubscribe_url: url,
  };
}
