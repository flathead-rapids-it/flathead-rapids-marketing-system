// Shared by the template, content and (later) send routes.
import { badRequest, conflict, unprocessable } from './errors.js';
import type { Queryable } from './db.js';
import { lintEmail, type ImageMeta, type LintResult, type TemplateKind } from './lint.js';
import { renderEmail, sampleContent, type Content } from './render.js';
import { bodyObject } from './validate.js';

/** Plain words for the two kinds, the same as the portal shows. marketing = "News and updates", guaranteed = "Service". */
export const kindName = (k: string): string => (k === 'guaranteed' ? 'Service' : 'News and updates');

/** Plain text for a template of one kind used in a send of the other kind. */
export const typeMismatchText = (kind: string, type: string): string =>
  `This template is for "${kindName(kind)}" emails, but this email is a "${kindName(type)}" email. Pick a "${kindName(type)}" template, or change the email type.`;

export const VERSION_COLS = 'id, template_id, version, mjml, text_override, note, lint, approved_by, approved_at, created_by, created_at';

/**
 * A layout version may be used by content only if it is a marketing layout, or a guaranteed one an admin approved.
 * M7 (sends) calls this again when a send starts. A guaranteed message skips every opt-out, so nobody but an admin decides.
 */
export function assertApproved(kind: TemplateKind, v: { approved_by: string | null }): void {
  if (kind === 'guaranteed' && !v.approved_by) throw conflict('TEMPLATE_NOT_APPROVED', 'A service-message layout needs an admin to approve this version before it can be used.');
}

export async function getTemplateVersion(q: Queryable, versionId: string): Promise<{ v: any; kind: TemplateKind }> {
  const { rows } = await q.query(
    `SELECT v.id, v.template_id, v.version, v.mjml, v.text_override, v.approved_by, v.approved_at, t.kind, t.archived
     FROM mail_template_versions v JOIN mail_templates t ON t.id = v.template_id WHERE v.id = $1`, [versionId]);
  if (!rows[0]) throw unprocessable('UNKNOWN_TEMPLATE_VERSION', 'email_template_version_id does not exist');
  return { v: rows[0], kind: rows[0].kind };
}

/** Lint a layout with example words, so a layout is checked when it is saved. */
export async function lintLayout(mjml: string, kind: TemplateKind, textOverride?: string | null): Promise<LintResult> {
  const c = sampleContent(mjml);
  const r = await renderEmail(mjml, c, textOverride);
  return lintEmail({ kind, subject: c.subject, preheader: c.preheader, mjml: r.mjml, html: r.html, text: r.text });
}

// ---- request bodies ----

export function parseContent(raw: unknown): Content & { images: ImageMeta[]; playerNames: { first_name: string; last_name: string }[] } {
  const b = bodyObject(raw);
  const str = (v: unknown, name: string, max: number) => {
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string' || v.length > max) throw badRequest(`${name} must be text up to ${max} characters`);
    return v;
  };
  const slotsIn = b.slots === undefined ? {} : b.slots;
  if (!slotsIn || typeof slotsIn !== 'object' || Array.isArray(slotsIn)) throw badRequest('slots must be an object');
  const slots: Record<string, string> = {};
  const entries = Object.entries(slotsIn as Record<string, unknown>);
  if (entries.length > 40) throw badRequest('At most 40 slots');
  for (const [k, v] of entries) {
    if (!/^[a-z_]{1,40}$/.test(k)) throw badRequest(`Bad slot name: ${k.slice(0, 40)}`);
    slots[k] = str(v, `slots.${k}`, 5000);
  }
  const list = (v: unknown, name: string): any[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > 20) throw badRequest(`${name} must be a list of up to 20`);
    return v;
  };
  const images: ImageMeta[] = list(b.images, 'images').map((x) => {
    if (!x || typeof x !== 'object' || typeof x.src !== 'string' || x.src.length > 500) throw badRequest('Each image needs a src');
    const n = (k: string) => (x[k] === undefined ? undefined : Number.isInteger(x[k]) && x[k] >= 0 ? (x[k] as number) : (() => { throw badRequest(`image ${k} must be a whole number`); })());
    return { src: x.src, width: n('width'), height: n('height'), bytes: n('bytes'), format: typeof x.format === 'string' ? x.format.slice(0, 20) : undefined };
  });
  const playerNames = list(b.check_names, 'check_names').map((x) => {
    if (!x || typeof x.first_name !== 'string' || typeof x.last_name !== 'string') throw badRequest('check_names needs first_name and last_name');
    return { first_name: x.first_name.slice(0, 80), last_name: x.last_name.slice(0, 80) };
  });
  return { subject: str(b.subject, 'subject', 200), preheader: str(b.preheader, 'preheader', 300), slots, images, playerNames };
}
