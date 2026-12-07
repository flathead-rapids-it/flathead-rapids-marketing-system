/**
 * Headless Chrome check: the Library detail panel must not make a second vertical scrollbar.
 *
 * Needs the portal running with a signed-in test account and NEXT_PUBLIC_API_URL=http://localhost:9999
 * (the API is mocked here by request interception; nothing leaves the machine).
 *
 *   node test/e2e/library-scroll.mjs http://localhost:3111 [outDir]
 *
 * Turns off overlay scrollbars (Chrome flag), so scrollbars take room and show, as on Windows. Overlay scrollbars on a Mac hide the bug.
 * Needs puppeteer-core and Chrome (CHROME env var, default the macOS path).
 * Exit code 1 when any case has more than one vertical scroller, or the page changes width when the panel opens.
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:3111';
const out = process.argv[3];
if (out) mkdirSync(out, { recursive: true });
const API = 'http://localhost:9999';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

const svg = (label, w = 800, h = 600) =>
  'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#7aa"/><text x="20" y="40" font-size="28">${label}</text></svg>`);

const asset = (i, extra = {}) => ({
  id: `a${i}`, media_type: 'photo', mime_type: 'image/jpeg', size_bytes: 123456, original_name: `IMG_${i}.jpg`, title: null, description: null,
  tags: ['soccer', 'goal'], uploaded_by: 'u1', uploader_name: 'Pat', uploader_contact_kind: 'email', uploader_contact: 'pat@example.com',
  created_at: '2026-11-01T12:00:00Z', captured_at: '2026-10-31T12:00:00Z', view_url: svg('photo ' + i), thumb_url: svg('t' + i, 400, 300), ...extra,
});
const ASSETS = [
  asset(0, { id: 'short', tags: [] }),
  asset(1, { id: 'long', tags: Array.from({ length: 40 }, (_, i) => `tag-number-${i}`), original_name: 'a-very-long-file-name-'.repeat(8) + '.jpg' }),
  asset(2, { id: 'video', media_type: 'video', mime_type: 'video/mp4', view_url: 'http://localhost:9999/v.mp4', poster_url: svg('poster'), playback_ready: true }),
  ...Array.from({ length: 40 }, (_, i) => asset(i + 3)),
];
const variants = (n) => Array.from({ length: n }, (_, i) => ({ id: `v${i}`, asset_id: 'x', preset: ['ig_square', 'ig_portrait', 'fb_landscape', 'story'][i % 4], view_url: svg('v' + i), crop: { x: 0, y: 0, w: 1, h: 1 } }));

async function newPage(browser, width, height) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: width < 700, hasTouch: width < 700 });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.origin !== API) return req.continue();
    if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: CORS });
    const json = (body) => req.respond({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (u.pathname.endsWith('/assets/stats')) return json({ total: 43, by_type: { photo: 42, video: 1 }, with_post_images: 3, without_post_images: 40, by_month: [] });
    if (/\/assets\/[^/]+\/variants$/.test(u.pathname)) return json({ data: variants(u.pathname.includes('/long/') ? 8 : 0) });
    if (u.pathname.endsWith('/assets')) return json({ data: ASSETS, next_cursor: null });
    if (u.pathname.endsWith('.mp4')) return req.respond({ status: 404, headers: CORS });
    return json({ data: [] });
  });
  return page;
}

/** Every element that draws its own vertical scrollbar, plus the page itself. */
const scrollers = () => {
  const found = [];
  const de = document.documentElement;
  const pageBar = window.innerWidth - de.clientWidth;
  if (de.scrollHeight > window.innerHeight && getComputedStyle(de).overflowY !== 'hidden' && getComputedStyle(document.body).overflowY !== 'hidden') found.push({ el: 'PAGE', bar: pageBar, can: de.scrollHeight - window.innerHeight });
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el);
    if (!/(auto|scroll)/.test(cs.overflowY)) continue;
    const can = el.scrollHeight - el.clientHeight;
    const bar = el.offsetWidth - el.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
    if (can > 1 || cs.overflowY === 'scroll') found.push({ el: `${el.tagName.toLowerCase()}${el.getAttribute('role') ? '[' + el.getAttribute('role') + ']' : ''}.${[...el.classList].slice(0, 2).join('.')}`, bar: Math.round(bar), can });
  }
  return { found, width: Math.round(document.querySelector('main').getBoundingClientRect().width), scrollbarsShown: found.filter((f) => f.can > 1).length };
};

const cases = [];
for (const [w, h] of [[1280, 800], [1440, 900], [390, 844], [320, 568]]) for (const id of ['short', 'long', 'video']) cases.push({ w, h, id });

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
  args: ['--no-sandbox', '--disable-features=OverlayScrollbar', '--user-data-dir=/tmp/chr-lib-scroll'],
});
let bad = 0;
for (const c of cases) {
  const page = await newPage(browser, c.w, c.h);
  await page.goto(`${base}/library/`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('ul button');
  const before = await page.evaluate(scrollers);
  const idx = ASSETS.findIndex((a) => a.id === c.id);
  await page.evaluate((i) => document.querySelectorAll('ul button')[i].click(), idx);
  await page.waitForSelector('[role=dialog]');
  await new Promise((r) => setTimeout(r, 600));
  const after = await page.evaluate(scrollers);
  const focus = await page.evaluate(() => document.activeElement?.textContent);
  // Wheel over the panel: the page behind must not move.
  const y0 = await page.evaluate(() => window.scrollY);
  await page.mouse.move(c.w - 40, c.h / 2);
  await page.mouse.wheel({ deltaY: 3000 });
  await new Promise((r) => setTimeout(r, 300));
  const y1 = await page.evaluate(() => window.scrollY);
  const wide = before.width !== after.width;
  if (out) await page.screenshot({ path: `${out}/${c.w}x${c.h}-${c.id}.png` });
  // Closing gives the page back: same width, scrolls again, focus returns to the tile.
  await page.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 300));
  const closed = await page.evaluate(scrollers);
  const back = await page.evaluate(() => document.activeElement?.tagName === 'BUTTON' && !!document.activeElement.closest('li'));
  const restored = closed.width === before.width && closed.found.some((f) => f.el === 'PAGE') && back;
  const ok = after.scrollbarsShown <= 1 && y0 === y1 && !wide && restored;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.w}x${c.h} ${c.id}: scrollbars=${after.scrollbarsShown} ${JSON.stringify(after.found.filter((f) => f.can > 1))} pageMovedBehindPanel=${y1 - y0} widthBefore=${before.width} widthOpen=${after.width} focus=${JSON.stringify(focus)} restoredOnClose=${restored}`);
  await page.close();
}
await browser.close();
process.exit(bad ? 1 : 0);
