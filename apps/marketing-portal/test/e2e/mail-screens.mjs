/**
 * Headless Chrome check of the Mail pages (templates, messages, suppressions, settings, sends, reports) at phone (390) and
 * desktop (1280) width, with a fake API (request interception). Checks: no sideways scroll, every button and field at least
 * 44 px high, a Copy link button, no max width. Saves screenshots.
 *
 * Needs the portal built or running with NEXT_PUBLIC_API_URL=http://localhost:9999 and the local-only fake sign-in patch of
 * packages/web-auth (localStorage.fakeAuth, never committed). Needs puppeteer-core and Chrome (CHROME env var).
 *
 *   OUT=/path/to/screens node test/e2e/mail-screens.mjs http://localhost:3111 [comma-separated name prefixes]
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'fs';

const base = process.argv[2] ?? 'http://localhost:3111';
const only = process.argv[3];
const out = process.env.OUT ?? '/tmp/mail-screens';
mkdirSync(out, { recursive: true });
const API = 'http://localhost:9999';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const U = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const [T1, T2, V1, V2, C1, CV1, SND1, SND2, SUP1, SUP2, SEND1, SEND2, G1, SEG1] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 'a', 'b', 'c', 'd', 'e'].map(U);

const lint = { ok: true, errors: [], warnings: [{ code: 'SUBJECT_LONG', message: 'The subject is over 60 characters. Some phones cut it off.' }], html_bytes: 20000 };
const badLint = { ok: false, errors: [{ code: 'PREHEADER_MISSING', message: 'Add a preview line. It shows after the subject in the inbox.' }], warnings: [], html_bytes: 20000 };
const tpl = (id, name, kind, extra = {}) => ({ id, name, kind, starter_key: 'newsletter', archived: false, current_version: 2, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T00:00:00Z', approved_by: kind === 'marketing' ? null : null, approved_at: null, lint, ...extra });
const MJML = '<mjml><mj-body><mj-section><mj-column><mj-text>{{slot:headline}}</mj-text><mj-text>{{slot_p:body}}</mj-text><mj-button href="{{slot:button_url}}">{{slot:button_text}}</mj-button></mj-column></mj-section></mj-body></mjml>';
const ver = (id, tid, n, extra = {}) => ({ id, template_id: tid, version: n, mjml: MJML, text_override: null, note: n === 1 ? 'First version' : 'Bigger button', lint, approved_by: null, approved_at: null, created_by: 'staff', created_at: '2026-12-01T00:00:00Z', ...extra });
const PAGE_HTML = (t) => `<html><body style="margin:0;font-family:Arial"><div style="background:#0b5cad;color:#fff;padding:16px;font-size:20px">Flathead Rapids</div><div style="padding:16px"><h1 style="font-size:22px">${t}</h1><p style="font-size:16px">Hi Riley, the game for Joey moved to 6 pm on Saturday.</p><p><a style="display:inline-block;background:#0b5cad;color:#fff;padding:14px 20px;border-radius:6px;text-decoration:none" href="https://example.org">See the schedule</a></p></div><div style="padding:16px;font-size:13px;color:#555">Flathead Rapids Youth Soccer, PO Box 2336, Columbia Falls, MT 59912</div></body></html>`;
const sup = (id, address, source, scope, reason) => ({ id, channel: 'email', address_norm: address, address, contact_point_id: 'cp' + id.slice(0, 2), scope, source, reason_code: reason, reason_text: null, send_id: null, set_by: null, created_at: '2026-12-05T10:00:00Z', updated_at: '2026-12-05T10:00:00Z', people: [{ id: 'p1', first_name: 'Jane', last_name: 'Roe' }] });
const send = (id, name, status, extra = {}) => ({
  id, name, type: 'marketing', status, purpose: null, sender_id: SND1, content_version_id: CV1, email_template_version_id: V1, subject: 'Saturday games moved', preheader: 'New times for U12 and U14',
  audience: { deliver_to: 'contacts', rule: { group_id: G1 }, source: { group_id: G1 } }, channels: ['email'], recipient_count: status === 'draft' ? null : 412, frozen_at: status === 'draft' ? null : '2026-12-14T09:00:00Z',
  scheduled_at: null, started_at: null, finished_at: null, test_sent_at: status === 'draft' ? null : '2026-12-14T08:00:00Z', pause_reason: null, paused_by: null, error: null, created_by: 'staff', updated_by: 'staff', created_at: '2026-12-14T07:00:00Z', updated_at: '2026-12-14T07:00:00Z', ...extra,
});
const report = {
  send: { id: SEND2, name: 'December news', type: 'marketing', status: 'sent', subject: 'December news' },
  headline: { to_mail: 412, mailed: 405, delivered: 396, bounced: 7, complained: 2, delivered_rate: 0.9778, bounce_rate: 0.0173, complaint_rate: 0.0049 },
  other: { accepted_no_result_yet: 0, pending: 0, sending: 0, failed: 0, unknown: 0, dry: 0, skipped: 7, skipped_by_reason: { unsubscribed: 5, bounced: 2 } },
  bounces: { permanent: 7, soft_events: 3, kinds: [{ bounce_type: 'Permanent', sub_type: 'General', n: 7 }] },
  complaints: { total: 2, kinds: [{ feedback_type: 'abuse', n: 2 }] },
  engagement: { opens_estimated: { recipients: 0, events: 0 }, clicks_estimated: { recipients: 0, events: 0, top_links: [] }, note: 'Opens are estimates.' },
  delays: 1,
};
const review = {
  send: { id: SEND1, name: 'Saturday games moved', type: 'marketing', status: 'draft', purpose: null, subject: 'Saturday games moved', preheader: 'New times for U12 and U14', frozen_at: null, test_sent_at: null },
  sender: { from_address: 'news@flatheadrapids.com', display_name: 'Flathead Rapids', reply_to: 'info@flatheadrapids.com' }, mode: 'off', kill_switch: { paused: false, reason: null, set_by: null, updated_at: null },
  frozen: false, as_of: '2026-12-14', deliver_to: 'contacts',
  counts: { subjects: 380, addresses_to_mail: 412, addresses_skipped: 9, skipped_by_reason: { unsubscribed: 6, bounced: 2, duplicate: 1 }, players_reached: 301, no_reachable_address: 4, only_suppressed: 3, no_birth_year: 0 },
  allowlist: { enabled: false, would_send: 412, of: 412 }, daily_cap: { cap: 5000, used: 0 },
  skipped: { items: [{ address: 'x@example.test', reason: 'unsubscribed' }], total: 9, truncated: false }, no_reachable_address: { items: [], total: 4, truncated: false }, only_suppressed: { items: [], total: 3, truncated: false }, no_birth_year: { items: [], total: 0, truncated: false },
  warnings: [], empty: false,
  samples: [{ to: 'sample@example.test', from: 'Flathead Rapids <news@flatheadrapids.com>', reply_to: 'info@flatheadrapids.com', subject: 'Saturday games moved', headers: {}, text: 'Hi', html: PAGE_HTML('Saturday games moved') }],
  blockers: [{ code: 'SEND_MODE_OFF', message: 'Sending is switched off (MAIL_SEND_MODE is off)', status: 409 }, { code: 'TEST_SEND_REQUIRED', message: 'Send a test of this mail first', status: 409 }],
};

const list = (data, extra = {}) => ({ data, ...extra });
function route(method, path, q) {
  const m = (re) => re.test(path);
  if (m(/\/template-starters$/)) return list([{ key: 'newsletter', name: 'Newsletter', kind: 'marketing', description: 'Headline, intro, picture, body, button.' }, { key: 'schedule-change', name: 'Schedule change', kind: 'guaranteed', description: 'A service message.' }]);
  if (m(/\/templates\/preview$/)) return { data: { html: PAGE_HTML('Example headline'), text: 'Example headline\n\nHi Riley', subject: 'Example subject', preheader: 'Example preview line', bytes: 20000, lint: q.id === 'bad' ? badLint : lint } };
  if (m(/\/templates\/[^/]+\/versions\/\d+$/)) return { data: ver(V2, T1, 2) };
  if (m(/\/templates\/[^/]+\/versions$/)) return list([ver(V2, T1, 2), ver(V1, T1, 1)]);
  if (m(/\/templates\/[^/]+$/)) return q.id === 'missing' ? [404, { code: 'NOT_FOUND', message: 'Template not found' }] : { data: { template: path.endsWith(T2) ? tpl(T2, 'Schedule change', 'guaranteed') : tpl(T1, 'Club newsletter', 'marketing'), version: ver(V2, T1, 2) } };
  if (m(/\/templates$/)) return list([tpl(T1, 'Club newsletter', 'marketing'), tpl(T2, 'Schedule change', 'guaranteed')]);
  if (m(/\/contents\/[^/]+$/)) return q.id === 'missing' ? [404, { code: 'NOT_FOUND', message: 'Content not found' }] : { data: { content: { id: C1, name: 'December news', archived: false, current_version: 1, created_by: 's', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T00:00:00Z' }, version: { id: CV1, content_id: C1, version: 1, subject: 'Saturday games moved', preheader: 'New times for U12 and U14', body: { slots: { headline: 'Games moved', body: 'Hello {{first_name|there}},\n\nSaturday games start at 6 pm.', button_text: 'See the schedule', button_url: 'https://example.org' } }, email_template_version_id: V2, lint, created_by: 's', created_at: '2026-12-10T00:00:00Z' } } };
  if (m(/\/contents$/)) return list([{ id: C1, name: 'December news', archived: false, current_version: 1, created_by: 's', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T00:00:00Z' }]);
  if (m(/\/senders$/)) return list([{ id: SND1, kind: 'marketing', channel: 'email', sender_ref: 'news', from_address: 'news@flatheadrapids.com', display_name: 'Flathead Rapids', reply_to: 'info@flatheadrapids.com', active: true }, { id: SND2, kind: 'guaranteed', channel: 'email', sender_ref: 'office', from_address: 'office@flatheadrapids.com', display_name: 'Flathead Rapids Club Office', reply_to: null, active: true }]);
  if (m(/\/suppressions\/[^/]+$/)) return q.id === 'missing' ? [404, { code: 'NOT_FOUND', message: 'Suppression not found' }] : { data: { ...sup(SUP1, 'parent@example.test', 'link', 'marketing', 'too_many'), events: [{ id: 'e1', event: 'opt_out', scope: 'marketing', source: 'link', reason_code: 'too_many', send_id: null, person_id: null, actor: null, created_at: '2026-12-05T10:00:00Z' }] } };
  if (m(/\/suppressions$/)) return { data: [sup(SUP1, 'parent@example.test', 'link', 'marketing', 'too_many'), sup(SUP2, 'old@example.test', 'bounce', 'all', 'other')], total: 2 };
  if (m(/\/settings$/)) return list([{ key: 'postal_address', value: 'PO Box 2336, Columbia Falls, MT 59912', default: '', is_default: false, updated_by: 'a', updated_at: '2026-12-10T00:00:00Z' }, { key: 'timezone', value: 'America/Denver', default: 'America/Denver', is_default: true, updated_by: null, updated_at: null }, { key: 'send_rate_per_sec', value: '5', default: '5', is_default: true, updated_by: null, updated_at: null }, { key: 'daily_cap', value: '5000', default: '5000', is_default: true, updated_by: null, updated_at: null }]);
  if (m(/\/send-control$/)) return { data: { mode: process.env.MODE ?? 'off', mode_note: null, kill_switch: { paused: false, reason: null, set_by: null, updated_at: null } } };
  if (m(/\/sends\/[^/]+\/review$/)) return { data: review };
  if (m(/\/sends\/[^/]+\/report$/)) return q.id === 'missing' ? [404, { code: 'NOT_FOUND', message: 'Send not found' }] : { data: report };
  if (m(/\/sends\/[^/]+\/recipients$/)) return list([{ id: 'r1', channel: 'email', address: 'a@example.test', status: 'delivered', skip_reason: null, first_name: 'Ann', ses_message_id: 'm1', attempts: 1, sent_at: '2026-12-14T09:01:00Z', error: null }]);
  if (m(/\/reports\/sends$/)) return list([{ id: SEND2, name: 'December news', type: 'marketing', status: 'sent', pause_reason: null, scheduled_at: null, started_at: '2026-12-14T09:00:00Z', finished_at: '2026-12-14T09:05:00Z', recipient_count: 412, mailed: 405, delivered: 396, bounced: 7, complained: 2, delivered_rate: 0.9778, bounce_rate: 0.0173, complaint_rate: 0.0049 }]);
  if (m(/\/sends\/[^/]+$/)) return q.id === 'missing' ? [404, { code: 'NOT_FOUND', message: 'Send not found' }] : { data: { ...(q.id === SEND2 ? send(SEND2, 'December news', 'sent') : send(SEND1, 'Saturday games moved', 'draft')), by_status: {}, skipped_by_reason: {} } };
  if (m(/\/sends$/)) return list([send(SEND1, 'Saturday games moved', 'draft'), send(SEND2, 'December news', 'sent'), send('f'.repeat(8) + '-ffff-4fff-8fff-' + 'f'.repeat(12), 'Reminder', 'scheduled', { scheduled_at: '2026-12-20T16:30:00Z' })]);
  if (m(/\/groups$/)) return list([{ id: G1, name: 'U12 parents', description: null, deliver_to: 'contacts', archived: false, member_count: 4 }]);
  if (m(/\/segments$/)) return list([{ id: SEG1, name: 'U14 this season', description: null, deliver_to: 'contacts', rule: { age_group: 'U14' }, archived: false }]);
  if (m(/\/audience\/preview$/)) return { data: { counts: { subjects: 380, addresses_to_mail: 412, addresses_skipped: 9, players_reached: 301 }, empty: false, warnings: [], suppression_checked: true, as_of: '2026-12-14', sample: [{ address: 'a@example.test', first_name: 'Ann', player_first_names: ['Joey'] }], no_reachable_address: { total: 4 }, only_suppressed: { total: 3 }, no_birth_year: { total: 0 } } };
  return list([]);
}

const CASES = [
  ['templates', '/mail/templates/'], ['templates-messages', '/mail/templates/?view=messages'], ['layout', `/mail/templates/edit/?id=${T1}`], ['layout-desktop-preview', `/mail/templates/edit/?id=${T2}&size=desktop`], ['layout-notfound', '/mail/templates/edit/?id=missing'],
  ['message', `/mail/messages/edit/?id=${C1}&layout=${T1}`], ['message-notfound', '/mail/messages/edit/?id=missing'],
  ['suppressions', '/mail/suppressions/'], ['suppression', `/mail/suppressions/view/?id=${SUP1}`], ['suppression-notfound', '/mail/suppressions/view/?id=missing'],
  ['settings', '/mail/settings/'], ['settings-notdeployed', '/mail/settings/', 'down'],
  ['hub', '/mail/'], ['sends', '/mail/sends/'], ['send-draft', `/mail/sends/view/?id=${SEND1}`], ['send-sent', `/mail/sends/view/?id=${SEND2}`], ['send-notfound', '/mail/sends/view/?id=missing'],
  ['wizard-type', '/mail/sends/new/'], ['wizard-message', '/mail/sends/new/?step=message&type=marketing'], ['wizard-audience', `/mail/sends/new/?step=audience&type=marketing&content=${CV1}&sender=${SND1}&aud=group:${G1}`],
  ['wizard-name', `/mail/sends/new/?step=name&type=marketing&content=${CV1}&sender=${SND1}&aud=group:${G1}`],
  ['reports', '/mail/reports/'], ['report', `/mail/reports/view/?id=${SEND2}`], ['report-notfound', '/mail/reports/view/?id=missing'],
].filter(([name]) => !only || only.split(',').some((p) => name.startsWith(p)));
const SIZES = [['phone', 390, 844], ['desktop', 1280, 800]];
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/home/edo/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome', headless: true, args: ['--no-sandbox'] });
let bad = 0;
for (const [sizeName, w, h] of SIZES) {
  for (const [name, path, mode] of CASES) {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h, isMobile: w < 700, hasTouch: w < 700 });
    await page.evaluateOnNewDocument(() => localStorage.setItem('fakeAuth', '1'));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const u = new URL(req.url());
      if (u.origin !== API) return req.continue();
      if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: CORS });
      const hdr = { ...CORS, 'content-type': 'application/json' };
      if (mode === 'down') return req.respond({ status: 404, headers: hdr, body: JSON.stringify({ message: 'Not Found' }) });
      const q = Object.fromEntries(new URL(page.url()).searchParams);
      const r = route(req.method(), u.pathname, q);
      const [status, body] = Array.isArray(r) ? r : [200, r];
      req.respond({ status, headers: hdr, body: JSON.stringify(body) });
    });
    await page.goto(base + path, { waitUntil: 'networkidle0', timeout: 90000 }).catch(() => {});
    await page.waitForSelector('main h1', { timeout: 60000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1800));
    const r = await page.evaluate(() => {
      const de = document.documentElement;
      const main = document.querySelector('main');
      const small = [...document.querySelectorAll('main button, main input:not([type=checkbox]):not([type=radio]):not([type=file]), main select, main textarea, main a[class*="inline-flex"]')]
        .filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && b.height < 43.5; }).map((e) => `${e.tagName} ${(e.textContent || e.getAttribute('aria-label') || '').slice(0, 30)} ${Math.round(e.getBoundingClientRect().height)}px`);
      return {
        overflow: de.scrollWidth > de.clientWidth + 1, mainWidth: Math.round(main?.getBoundingClientRect().width ?? 0), viewport: de.clientWidth,
        small, copyLink: [...document.querySelectorAll('main button')].some((b) => /Copy link|Link copied/.test(b.textContent || '')), h1: document.querySelector('main h1')?.textContent,
      };
    });
    const fails = [];
    if (r.overflow) fails.push('sideways scroll');
    if (r.small.length) fails.push(`small targets: ${r.small.slice(0, 4).join('; ')}`);
    if (!r.copyLink) fails.push('no Copy link button');
    if (sizeName === 'desktop' && r.mainWidth < 900) fails.push(`main only ${r.mainWidth}px wide`);
    await page.screenshot({ path: `${out}/${sizeName}-${name}.png`, fullPage: true });
    console.log(`${fails.length ? 'FAIL' : 'ok  '} ${sizeName} ${name}: ${r.h1} ${fails.join(' | ')}`);
    bad += fails.length ? 1 : 0;
    await page.close();
  }
}
await browser.close();
process.exit(bad ? 1 : 0);
