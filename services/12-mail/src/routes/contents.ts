// Message contents: what staff write once (subject, preview line, the words for each slot of a layout), as immutable
// versions (data model v3, 3.12). v1 fills the email fields only. A send points at one version (M7).
import { Router } from 'express';
import { actorOf, staff } from '../lib/auth.js';
import { getStore } from '../lib/db.js';
import { badRequest, notFound } from '../lib/errors.js';
import { h, paging } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { lintEmail } from '../lib/lint.js';
import { renderEmail } from '../lib/render.js';
import { assertApproved, getTemplateVersion, parseContent } from '../lib/templates.js';
import { inTransaction } from '../lib/tx.js';
import { bodyObject, bool, onlyKeys, text } from '../lib/validate.js';

export const router = Router();

const COLS = 'id, name, archived, current_version, created_by, created_at, updated_at';
const VCOLS = 'id, content_id, version, subject, preheader, body, email_template_version_id, lint, created_by, created_at';

router.get('/contents', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 100, 500);
  const { rows } = await getStore().query(
    // kind is the kind of the layout the current version sits on (NULL while nothing is saved). It is not stored on the content.
    `SELECT ${COLS.split(', ').map((c) => 'c.' + c).join(', ')}, t.kind
     FROM message_contents c
     LEFT JOIN message_content_versions v ON v.content_id = c.id AND v.version = c.current_version
     LEFT JOIN mail_template_versions tv ON tv.id = v.email_template_version_id
     LEFT JOIN mail_templates t ON t.id = tv.template_id
     ${req.query.archived === 'true' ? '' : 'WHERE c.archived = FALSE'} ORDER BY c.updated_at DESC, c.id LIMIT $1 OFFSET $2`, [limit, offset]);
  res.json({ data: rows, limit, offset });
}));

router.post('/contents', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['name']);
  const { rows } = await getStore().query(`INSERT INTO message_contents (name, created_by) VALUES ($1, $2) RETURNING ${COLS}`, [text(b.name, 'name', { required: true, max: 160 }), actorOf(req)]);
  res.status(201).json({ data: rows[0] });
}));

router.get('/contents/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const { rows } = await getStore().query(`SELECT ${COLS} FROM message_contents WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Content');
  const { rows: v } = await getStore().query(`SELECT ${VCOLS} FROM message_content_versions WHERE content_id = $1 AND version = $2`, [id, rows[0].current_version]);
  const kind = v[0] ? (await getTemplateVersion(getStore(), v[0].email_template_version_id)).kind : null;
  res.json({ data: { content: { ...rows[0], kind }, version: v[0] ?? null } });
}));

router.patch('/contents/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['name', 'archived']);
  const name = text(b.name, 'name', { max: 160 });
  const archived = bool(b.archived, 'archived');
  if (name === undefined && archived === undefined) throw badRequest('Nothing to change');
  const { rows } = await getStore().query(`UPDATE message_contents SET name = COALESCE($2, name), archived = COALESCE($3, archived), updated_at = NOW() WHERE id = $1 RETURNING ${COLS}`, [id, name ?? null, archived ?? null]);
  if (!rows[0]) throw notFound('Content');
  res.json({ data: rows[0] });
}));

router.get('/contents/:id/versions', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const { rows } = await getStore().query(`SELECT ${VCOLS} FROM message_content_versions WHERE content_id = $1 ORDER BY version DESC`, [id]);
  res.json({ data: rows });
}));

router.get('/contents/:id/versions/:version', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const n = Number(req.params.version);
  if (!Number.isInteger(n) || n < 1) throw badRequest('Version must be a whole number from 1');
  const { rows } = await getStore().query(`SELECT ${VCOLS} FROM message_content_versions WHERE content_id = $1 AND version = $2`, [id, n]);
  if (!rows[0]) throw notFound('Content version');
  res.json({ data: rows[0] });
}));

// Which message holds this version? A send stores only the version id (the portal's create flow needs the message to edit the words).
router.get('/content-versions/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const { rows } = await getStore().query(`SELECT ${VCOLS} FROM message_content_versions WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Content version');
  res.json({ data: rows[0] });
}));

// POST /contents/:id/versions { subject, preheader, slots, images?, check_names?, email_template_version_id }
// Saved even when lint has errors (a draft). The lint result is stored with the version, and M7 refuses to send a version whose lint is not ok.
router.post('/contents/:id/versions', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['subject', 'preheader', 'slots', 'images', 'check_names', 'email_template_version_id']);
  const content = parseContent({ subject: b.subject, preheader: b.preheader, slots: b.slots, images: b.images, check_names: b.check_names });
  const tvId = uuid(b.email_template_version_id, 'email_template_version_id');
  const { rows: c } = await getStore().query('SELECT id FROM message_contents WHERE id = $1', [id]);
  if (!c[0]) throw notFound('Content');
  const { v: layout, kind } = await getTemplateVersion(getStore(), tvId);
  assertApproved(kind, layout);
  const r = await renderEmail(layout.mjml, content, layout.text_override);
  const lint = lintEmail({ kind, subject: content.subject, preheader: content.preheader, mjml: r.mjml, html: r.html, text: r.text, images: content.images, playerNames: content.playerNames });
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    const { rows } = await q.query('UPDATE message_contents SET current_version = current_version + 1, updated_at = NOW() WHERE id = $1 RETURNING current_version', [id]);
    const { rows: v } = await q.query(
      `INSERT INTO message_content_versions (content_id, version, subject, preheader, body, email_template_version_id, lint, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${VCOLS}`,
      [id, rows[0].current_version, content.subject, content.preheader, JSON.stringify({ slots: content.slots, images: content.images }), tvId, JSON.stringify(lint), actor]);
    return v[0];
  });
  res.status(201).json({ data: row });
}));
