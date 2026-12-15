// Shared by the mail-pages-*.test.ts files and the frame test. Not a test itself (jest only runs *.test.ts).
import { renderToStaticMarkup } from 'react-dom/server';
import type { Report, Send, Suppression, Template } from '../../lib/mail-api';

export const html = (el: React.ReactElement) => renderToStaticMarkup(el);
export const ID = '11111111-2222-3333-4444-555555555555';
export const lint = { ok: false, errors: [{ code: 'SUBJECT_MISSING', message: 'Add a subject.' }], warnings: [{ code: 'SUBJECT_LONG', message: 'The subject is long.' }], html_bytes: 100 };
export const tpl: Template = { id: ID, name: 'Service note', kind: 'guaranteed', starter_key: null, archived: false, current_version: 2, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', approved_by: null, approved_at: null, lint: null };
export const sup: Suppression = { id: ID, channel: 'email', address_norm: 'a@b.org', address: 'a@b.org', contact_point_id: null, scope: 'marketing', source: 'link', reason_code: 'too_many', reason_text: null, send_id: null, set_by: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', people: [{ id: 'p1', first_name: 'Jane', last_name: 'Roe' }] };

export const SEND: Send = {
  id: ID, name: 'Saturday games', type: 'marketing', status: 'draft', purpose: null, sender_id: ID, content_version_id: ID, subject: 'Games moved', preheader: 'New times', audience: { deliver_to: 'contacts', rule: {} }, channels: ['email'],
  recipient_count: null, frozen_at: null, scheduled_at: null, started_at: null, finished_at: null, test_sent_at: null, pause_reason: null, error: null, created_by: null, created_at: '2026-12-14T07:00:00Z', updated_at: '2026-12-14T07:00:00Z',
};
export const REPORT: Report = {
  send: { id: ID, name: 'December news', type: 'marketing', status: 'sent', subject: 'December news' },
  headline: { to_mail: 412, mailed: 405, delivered: 396, bounced: 7, complained: 2, delivered_rate: 0.9778, bounce_rate: 0.0173, complaint_rate: 0.0049 },
  other: { accepted_no_result_yet: 0, pending: 0, sending: 0, failed: 1, unknown: 0, dry: 0, skipped: 7, skipped_by_reason: { unsubscribed: 5, bounced: 2 } },
  bounces: { permanent: 7, soft_events: 0, kinds: [] }, complaints: { total: 2, kinds: [] },
  engagement: { opens_estimated: { recipients: 0, events: 0 }, clicks_estimated: { recipients: 0, events: 0, top_links: [] }, note: 'Opens are estimates.' }, delays: 0,
};
