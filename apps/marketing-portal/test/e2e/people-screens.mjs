/**
 * Headless Chrome check of the People pages at phone (390) and desktop (1280) width, with a fake API (request interception).
 * Checks: no sideways scroll, every button and field at least 44 px high, a Copy link button, no max width. Saves screenshots.
 *
 * Needs the portal running (next dev -p 3111, NEXT_PUBLIC_API_URL=http://localhost:9999) and the local-only fake sign-in patch of
 * packages/web-auth (localStorage.fakeAuth, never committed). Needs puppeteer-core and Chrome (CHROME env var).
 *
 *   OUT=/path/to/screens node test/e2e/people-screens.mjs http://localhost:3111
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'fs';

const base = process.argv[2] ?? 'http://localhost:3111';
const out = process.env.OUT ?? '/tmp/people-screens';
mkdirSync(out, { recursive: true });
const API = 'http://localhost:9999';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const T1 = '33333333-3333-4333-8333-333333333333';
const T0 = '44444444-4444-4444-8444-444444444444';
const S1 = '55555555-5555-4555-8555-555555555555';
const I1 = '66666666-6666-4666-8666-666666666666';
const person = (id, f, l, extra = {}) => ({ id, first_name: f, last_name: l, aka: [], birth_year: 2014, is_player: true, status: 'active', merged_into_id: null, channel_mode: 'all', source: 'csv', notes: null, created_by: 'staff', created_at: '2026-01-01T00:00:00Z', updated_by: null, updated_at: '2026-01-02T00:00:00Z', ...extra });
const addr = (id, a, state, shared = false) => ({ id, person_id: P1, contact_point_id: 'c' + id, label: 'home', priority: 1, is_primary: id === 'a1', added_by: 'staff', added_at: '2026-01-01T00:00:00Z', removed_at: null, removed_reason: null, address: a, verified_at: null, state, shared, shared_with_count: shared ? 1 : 0 });
const rel = { id: 'r1', player_id: P1, contact_id: P2, relation: 'parent', relation_note: null, started_on: '2026-01-02', ended_on: null, end_reason: null, set_by: 'staff', set_at: '2026-01-02T10:00:00Z', ended_by: null, source: 'csv' };
const detail = { ...person(P1, 'Joey', 'Doe'), addresses: [addr('a1', 'john.doe@example.test', 'verified', true), addr('a2', 'joey.doe@example.test', 'opted_out')], relationships: { as_player: [rel], as_contact: [] }, recipients: [] };
const season = { id: S1, name: 'Spring 2026', starts_on: '2026-03-01', ends_on: '2026-06-30' };
const team = { id: T1, season_id: S1, name: 'U12 Blue', age_group: 'U12', status: 'active', carried_from_team_id: T0 };
const team0 = { ...team, id: T0, name: 'U11 Blue', season_id: 'old', carried_from_team_id: null };
const roster = { id: 'm1', season_id: S1, team_id: T1, person_id: P1, role: 'player', started_on: '2026-03-01', ended_on: null, note: null, team_name: 'U12 Blue', age_group: 'U12', season_name: 'Spring 2026', first_name: 'Joey', last_name: 'Doe', person_status: 'active' };
const preview = {
  import_id: I1, status: 'previewed', plan_hash: 'h', can_apply: false, blockers: ['1 possible duplicates must be resolved', '1 rows have errors: fix the file, or apply with skip_error_rows'], not_checked: ['suppressed addresses (arrives with M5)'],
  counts: { rows_total: 12, people_created: 9, people_matched: 2, addresses_created: 8, address_links_created: 8, relationships_created: 4, recipient_links_created: 8, rows_possible_duplicate: 1, rows_blocked: 0, rows_error: 1, warnings: 2 },
  players_without_address: [{ row_no: 5, name: 'Jamie Roe' }],
  possible_duplicates: [{ row_no: 3, ref: 'x', name: 'Joey Doe', candidates: [{ kind: 'existing', person_id: P1, name: 'Joey Doe', birth_year: 2014, reason: 'same_name' }] }],
  rows: [{ row_no: 7, name: 'Bad Row', status: 'error', errors: [{ code: 'FORMULA_CELL', message: 'A cell starts with =, which a spreadsheet could run. Remove it.' }], warnings: [] }], rows_with_issues: 1,
};
const imp = { id: I1, filename: 'spring-roster.csv', status: 'previewed', row_count: 12, planned_counts: preview.counts, applied_counts: {}, uploaded_at: '2026-12-13T10:00:00Z', last_error: null };

const list = (data) => ({ data });
function route(method, path, q) {
  const m = (re) => re.test(path);
  if (m(/^\/mail\/v1\/people$/)) return list([person(P1, 'Joey', 'Doe'), person(P2, 'John', 'Doe', { is_player: false, birth_year: null }), person('3', 'Jamie', 'Roe')]);
  if (m(/^\/mail\/v1\/people\/[^/]+$/)) return q.id === 'missing' ? [404, { code: 'NOT_FOUND', message: 'Person not found' }] : { data: path.endsWith(P2) ? { ...person(P2, 'John', 'Doe', { is_player: false }), addresses: [addr('a1', 'john.doe@example.test', 'verified', true)], relationships: { as_player: [], as_contact: [{ ...rel }] }, recipients: [] } : detail };
  if (m(/\/people\/[^/]+\/audit$/)) return list([{ id: 'au1', entity: 'person_email', entity_id: 'a1', action: 'create', changes: { address_norm: [null, 'john.doe@example.test'] }, actor: 'staff', at: '2026-01-01T00:00:00Z' }]);
  if (m(/\/people\/[^/]+\/roster$/)) return list([roster]);
  if (m(/\/players\/[^/]+\/recipients$/)) return list([{ id: 'l1', player_id: P1, person_contact_point_id: 'a1', relationship_id: 'r1', started_on: '2026-01-02', ended_on: null, set_by: 'staff', owner_id: P2, address: 'john.doe@example.test', address_removed_at: null, relation: 'parent' }]);
  if (m(/\/seasons$/)) return list([season, { id: 'old', name: 'Fall 2025', starts_on: '2025-09-01', ends_on: '2025-11-30' }]);
  if (m(/\/teams$/)) return list([team, team0]);
  if (m(/\/teams\/[^/]+$/)) return { data: team };
  if (m(/\/teams\/[^/]+\/roster$/)) return list([roster]);
  if (m(/\/copy-roster$/)) return { data: [roster], skipped: [{ person_id: P2, role: 'player', reason: 'NOT_A_PLAYER' }], as_of: '2025-11-30', started_on: '2026-03-01', dry_run: true };
  if (m(/\/groups$/)) return list([{ id: 'g1', name: 'Coaches', description: null, deliver_to: 'players', archived: false, member_count: 4 }]);
  if (m(/\/segments$/)) return list([]);
  if (m(/\/imports$/)) return list([imp]);
  if (m(/\/imports\/[^/]+$/)) return { data: imp };
  if (m(/\/imports\/[^/]+\/preview$/)) return { data: preview };
  if (m(/\/suppressions$/)) return { data: [], total: 7 };
  return list([]);
}

const CASES = [
  ['people', '/people/'], ['person-details', `/people/view/?id=${P1}`], ['person-emails', `/people/view/?id=${P1}&tab=emails`], ['person-relationships', `/people/view/?id=${P1}&tab=relationships`],
  ['person-links', `/people/view/?id=${P1}&tab=links`], ['person-roster', `/people/view/?id=${P1}&tab=roster`], ['person-audit', `/people/view/?id=${P1}&tab=audit`], ['person-notfound', '/people/view/?id=missing'],
  ['seasons', '/people/seasons/'], ['teams', '/people/teams/'], ['team', `/people/teams/view/?id=${T1}`], ['groups', '/people/groups/'], ['import', '/people/import/'], ['import-open', `/people/import/?import=${I1}`], ['mail', '/mail/'],
  ['people-notdeployed', '/people/', 'down'],
];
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
    await new Promise((r) => setTimeout(r, 1500));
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
