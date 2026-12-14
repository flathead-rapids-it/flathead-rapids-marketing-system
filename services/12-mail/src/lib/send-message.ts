// From a send and one recipient to the exact mail the gate gets. The worker, the test send and the review sample all use it,
// so what a person previews is what is sent. Nothing here talks to SES.
import type { Queryable } from './db.js';
import { conflict, unprocessable } from './errors.js';
import { joinNames } from './merge.js';
import { forRecipient, renderEmail, type Rendered } from './render.js';
import type { OutMail } from './ses.js';
import { signToken } from './token.js';
import { assertApproved, getTemplateVersion } from './templates.js';
import { UUID_RE } from './ids.js';

/** A token that resolves to no address. Test sends and previews use it, so trying the link changes nothing (plan review U6). */
export const NO_ADDRESS_ID = '00000000-0000-4000-8000-000000000000';

export interface SendLike { id: string; type: 'marketing' | 'guaranteed'; sender_id: string; content_version_id: string; email_template_version_id: string; subject: string }
export interface SenderRow { id: string; kind: string; from_address: string; display_name: string; reply_to: string | null; active: boolean; channel: string }
export interface RenderedContent { rendered: Rendered; subject: string; kind: 'marketing' | 'guaranteed' }

const cache = new Map<string, RenderedContent>();

/** Loads and renders the pinned content version once per Lambda instance (versions never change). Re-checks approval and type every time it loads. */
export async function loadContent(q: Queryable, send: SendLike): Promise<RenderedContent> {
  const hit = cache.get(send.content_version_id);
  if (hit) return hit;
  const cv = (await q.query(`SELECT subject, preheader, body, email_template_version_id FROM message_content_versions WHERE id = $1`, [send.content_version_id])).rows[0];
  if (!cv) throw unprocessable('UNKNOWN_CONTENT_VERSION', 'The pinned content version does not exist');
  const { v, kind } = await getTemplateVersion(q, cv.email_template_version_id);
  assertApproved(kind, v);
  if (kind !== send.type) throw conflict('TYPE_MISMATCH', `This is a ${send.type} send but the layout is a ${kind} layout`);
  const rendered = await renderEmail(v.mjml, { subject: cv.subject, preheader: cv.preheader, slots: cv.body?.slots ?? {} }, v.text_override);
  const out = { rendered, subject: cv.subject as string, kind };
  cache.set(send.content_version_id, out);
  if (cache.size > 20) cache.delete(cache.keys().next().value as string);
  return out;
}

/** Tests only. */
export const clearContentCache = () => cache.clear();

export function publicBase(env: NodeJS.ProcessEnv = process.env): string | null {
  const b = (env.MAIL_PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s/]+$/i.test(b) ? b : null;
}

export interface RecipientValues {
  to: string;
  first_name: string | null;
  players: string[];
  /** contact_points.id. Null or a test send: the token points at nothing. */
  contactPointId: string | null;
  sendId: string | null;
  recipientId: string | null;
}

/** Open and click tracking is on only when Terraform sets MAIL_TRACKING=1 (mail_tracking_enabled), after the tracking domain is live. */
export const trackingOn = (env: NodeJS.ProcessEnv = process.env): boolean => env.MAIL_TRACKING === '1';

/**
 * SES rewrites every link in the HTML when the configuration set tracks clicks. The unsubscribe link must stay the exact address
 * we signed, so its tag gets ses:no-track (SES removes the attribute before delivery):
 * https://docs.aws.amazon.com/ses/latest/dg/faqs-metrics.html . The List-Unsubscribe header is not part of the body, SES leaves it alone.
 */
export function keepLinkPlain(html: string, url: string): string {
  return html.replace(/<a\b[^>]*>/gi, (tag) => ((tag.includes(`href="${url}"`) || tag.includes(`href="${url.replace(/&/g, "&amp;")}"`)) && !/ses:no-track/i.test(tag) ? tag.replace(/^<a\b/i, '<a ses:no-track') : tag));
}

export interface BuildOptions { subjectPrefix?: string; env?: NodeJS.ProcessEnv }

/** Builds the mail. Throws when a merge tag or marker is left in it, or a marketing mail cannot carry its unsubscribe link. */
export function buildMail(send: SendLike, sender: SenderRow, c: RenderedContent, r: RecipientValues, opts: BuildOptions = {}): OutMail {
  const env = opts.env ?? process.env;
  const values: Record<string, string> = { first_name: r.first_name ?? '', player_first_names: joinNames(r.players) };
  const headers: Record<string, string> = {};
  if (send.type === 'marketing') {
    const base = publicBase(env);
    if (!base) throw conflict('PUBLIC_BASE_URL_MISSING', 'MAIL_PUBLIC_BASE_URL is not set to an https address, so a marketing mail cannot carry its unsubscribe link');
    const cp = r.contactPointId && UUID_RE.test(r.contactPointId) ? r.contactPointId : NO_ADDRESS_ID;
    const token = signToken({ purpose: 'unsub', contactPointId: cp, sendId: r.sendId && UUID_RE.test(r.sendId) ? r.sendId : null });
    values.unsubscribe_url = `${base}/unsubscribe/?t=${token}`;
    // RFC 8058: one-click needs both headers, an https URL, and the exact POST body List-Unsubscribe=One-Click.
    headers['List-Unsubscribe'] = `<${base}/mail/v1/public/unsubscribe/${token}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  const out = forRecipient(c.rendered, c.subject, values);
  if (values.unsubscribe_url && trackingOn(env)) out.html = keepLinkPlain(out.html, values.unsubscribe_url);
  if (/\{\{|\[\[/.test(out.html + out.text + out.subject)) throw conflict('UNFILLED_TAG', 'The mail still has a merge tag or marker in it');
  const tags: Record<string, string> = {};
  if (r.sendId) tags.send_id = r.sendId;
  if (r.recipientId) tags.recipient_id = r.recipientId;
  return {
    type: send.type,
    fromAddress: sender.from_address,
    fromName: sender.display_name,
    to: r.to,
    replyTo: sender.reply_to,
    subject: `${opts.subjectPrefix ?? ''}${out.subject}`,
    html: out.html,
    text: out.text,
    headers,
    tags,
    sendId: r.sendId,
  };
}

export async function getSender(q: Queryable, id: string): Promise<SenderRow | null> {
  return (await q.query(`SELECT id, kind, channel, from_address, display_name, reply_to, active FROM mail_senders WHERE id = $1`, [id])).rows[0] ?? null;
}
