/**
 * Headless Chrome check: on desktop the left nav stays in view while the page scrolls, and its last item stays reachable.
 *
 * Needs the portal running with a signed-in test account and NEXT_PUBLIC_API_URL=http://localhost:9999
 * (the API is mocked by request interception; nothing leaves the machine). With a fake sign-in (a local-only patch of the shared AuthProvider that sets an admin account when localStorage.fakeAuth is set; never committed)
 * set localStorage.fakeAuth; against a real sign-in pass a storage-state-free run and skip this script.
 *
 *   node test/e2e/sticky-nav.mjs http://localhost:3111
 *
 * Needs puppeteer-core and Chrome (CHROME env var). Exit code 1 when a case fails.
 */
import puppeteer from 'puppeteer-core';

const base = process.argv[2] ?? 'http://localhost:3111';
const API = 'http://localhost:9999';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const pages = process.env.PAGES ? JSON.parse(process.env.PAGES) : ['/today/', '/measure/', '/library/', '/objectives/', '/reels/'];
const sizes = process.env.SIZES ? JSON.parse(process.env.SIZES) : [[1600, 900], [1280, 800], [1280, 700], [375, 812]];
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/home/edo/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
  args: ['--no-sandbox', '--disable-features=OverlayScrollbar'],
});
let bad = 0;
for (const [w, h] of sizes) {
  for (const path of pages) {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h, isMobile: w < 700, hasTouch: w < 700 });
    await page.evaluateOnNewDocument(() => localStorage.setItem('fakeAuth', '1'));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (new URL(req.url()).origin !== API) return req.continue();
      if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: CORS });
      req.respond({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify({ data: [], total: 3 }) });
    });
    await page.goto(base + path, { waitUntil: 'networkidle0' }).catch(() => {});
    await page.waitForSelector('main', { timeout: 30000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
    const r = await page.evaluate(async () => {
      const nav = document.querySelector('nav[aria-label="Main, desktop"]');
      const shown = !!nav && getComputedStyle(nav).display !== 'none';
      const natural = document.documentElement.scrollHeight;
      // Short pages get a tall spacer so there is something to scroll.
      const sp = document.createElement('div');
      sp.style.height = '3000px';
      (nav?.nextElementSibling ?? document.body).appendChild(sp);
      const de = document.documentElement;
      const top0 = shown ? nav.getBoundingClientRect().top : null;
      const wBefore = document.querySelector('main')?.getBoundingClientRect().width;
      window.scrollTo(0, 2000);
      await new Promise((r) => setTimeout(r, 200));
      const nr = shown ? nav.getBoundingClientRect() : null;
      const items = shown ? [...nav.querySelectorAll('a,button')] : [];
      const last = items.at(-1)?.getBoundingClientRect();
      const out = {
        shown, natural, vh: innerHeight, scrolled: Math.round(scrollY),
        navTopBefore: top0 && Math.round(top0), navTopAfter: nr && Math.round(nr.top), navBottomAfter: nr && Math.round(nr.bottom),
        navScrolls: shown ? nav.scrollHeight > nav.clientHeight + 1 : null,
        lastVisible: last ? last.top >= 0 && last.bottom <= innerHeight : null,
        mainWidth: Math.round(wBefore), mainWidthAfter: Math.round(document.querySelector('main')?.getBoundingClientRect().width ?? 0),
        hBar: de.scrollWidth > de.clientWidth,
      };
      // Reach the last item by scrolling the nav itself when it is taller than the screen.
      if (shown && last && !out.lastVisible) { nav.scrollTop = nav.scrollHeight; const l2 = items.at(-1).getBoundingClientRect(); out.lastReachable = l2.bottom <= innerHeight; }
      return out;
    });
    const want = w >= 768;
    const ok = want
      ? r.shown && r.navTopAfter === 0 && r.navBottomAfter <= h && r.mainWidth === r.mainWidthAfter && !r.hBar && (r.lastVisible || r.lastReachable)
      : !r.shown;
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${w}x${h} ${path} ${JSON.stringify(r)}`);
    await page.close();
  }
}
await browser.close();
process.exit(bad ? 1 : 0);
