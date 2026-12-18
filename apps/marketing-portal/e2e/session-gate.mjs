// Real-browser check of the sign-in gate (Chromium, fake Microsoft, fake API). Not part of CI (needs Chromium + playwright-core).
// Build and run as described at the top of session-hang.mjs, then: node e2e/session-gate.mjs
import { createRequire } from 'node:module';
import { serveStatic, makeEntra, makeApi } from './harness.mjs';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url)('playwright-core');

const PORT = Number(process.env.PORT ?? 3055);
const ORIGIN = `http://localhost:${PORT}`;
const DEEP = '/today/?id=abc123&x=review#panel=info';
// Anything that only the signed-in app draws: menu, page names, sign-out.
const APP_TEXT = /Keyboard shortcuts|Skip to content|Sign out|Moderation/;
// Records every distinct body text (also across the redirect, via localStorage) with the API call count at that moment.
const RECORD = `
(() => { const log = (t) => { try { const a = JSON.parse(localStorage.getItem('__texts') || '[]'); if (a[a.length-1] !== t) { a.push(t); localStorage.setItem('__texts', JSON.stringify(a)); } } catch {} };
const tick = () => { if (window.__stop) return; log((document.body && document.body.innerText || '').trim().slice(0, 300)); requestAnimationFrame(tick); }; requestAnimationFrame(tick); })();
`;

const srv = await serveStatic();
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`); };
const texts = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('__texts') || '[]'));

async function fresh(state0 = {}) {
  const ctx = await browser.newContext();
  const state = { mode: 'ok', counts: {}, expiresIn: 3600, offset: 0, ...state0 };
  makeEntra(ctx, state);
  const apiAt = [];
  makeApi(ctx, state);
  await ctx.addInitScript(RECORD);
  const page = await ctx.newPage();
  const nav = [];
  if (process.env.DEBUG_ERR) { page.on('pageerror', (e) => console.error('PAGEERROR', String(e).slice(0, 400))); page.on('console', (m) => m.type() === 'error' && console.error('CONSOLE', m.text().slice(0, 300))); }
  page.on('request', (r) => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) nav.push(r.url()); });
  return { ctx, page, state, nav, apiAt };
}

// 1. Signed out: no app content, no API call, one redirect to Microsoft, back on the same address.
{
  const { ctx, page, state, nav } = await fresh();
  await page.goto(`${ORIGIN}${DEEP}`);
  await page.waitForFunction(() => /Keyboard shortcuts|Sign out/.test(document.body.innerText), null, { timeout: 20000 }).catch(() => {});
  const t = await texts(page);
  const beforeApp = t.slice(0, t.findIndex((x) => APP_TEXT.test(x)) === -1 ? t.length : t.findIndex((x) => APP_TEXT.test(x)));
  check('signed out: only blank/splash text before sign-in', beforeApp.every((x) => x === '' || /^Signing you in/.test(x)), JSON.stringify(beforeApp));
  check('signed out: one trip to Microsoft sign-in', (state.counts.authorize ?? 0) === 1, `authorize=${state.counts.authorize}`);
  const u = new URL(page.url());
  check('signed out: returned to the same address (path, query, hash)', u.pathname + u.search + u.hash === DEEP, u.pathname + u.search + u.hash);
  await page.waitForTimeout(1500);
  const b1 = await page.evaluate(() => document.body.innerText);
  check('signed in after return: app is shown', /Keyboard shortcuts|Sign out/.test(b1), b1.slice(0, 80));
  await ctx.close();
}

// 2. Signed out, no API call at all before sign-in is done.
{
  const { ctx, page, state } = await fresh();
  let apiBeforeSignIn = null;
  await ctx.route('https://login.microsoftonline.com/**/authorize*', async (route) => { if (apiBeforeSignIn === null) apiBeforeSignIn = state.counts.api ?? 0; await route.fallback(); }, { times: 1 });
  await page.goto(`${ORIGIN}/today/`);
  await page.waitForFunction(() => /Keyboard shortcuts|Sign out/.test(document.body.innerText), null, { timeout: 20000 }).catch(() => {});
  check('signed out: no API call before the sign-in redirect', apiBeforeSignIn === 0, `api calls=${apiBeforeSignIn}`);
  await ctx.close();
}

// 3. Valid session: reload shows the app without a long blank and without a sign-in trip.
{
  const { ctx, page, state } = await fresh();
  await page.goto(`${ORIGIN}${DEEP}`);
  await page.waitForFunction(() => /Sign out/.test(document.body.innerText), null, { timeout: 20000 });
  await page.evaluate(() => { window.__stop = true; localStorage.removeItem('__texts'); });
  state.counts = {};
  const t0 = Date.now();
  await page.reload();
  await page.waitForFunction(() => /Sign out/.test(document.body.innerText), null, { timeout: 20000 });
  const ms = Date.now() - t0;
  const t = await texts(page);
  check('valid session: no sign-in trip on reload', (state.counts.authorize ?? 0) === 0, `authorize=${state.counts.authorize}`);
  check('valid session: no "Signing you in" text flashed', !t.some((x) => /Signing you in/.test(x)), JSON.stringify(t.slice(0, 3)));
  check('valid session: app visible within 3 s of reload', ms < 3000, `${ms} ms`);
  check('valid session: same address', page.url() === `${ORIGIN}${DEEP}`, page.url());
  await ctx.close();
}

// 4. Expired session (refresh token refused): exactly one sign-in trip, back on the same address.
{
  const { ctx, page, state } = await fresh();
  await page.goto(`${ORIGIN}${DEEP}`);
  await page.waitForFunction(() => /Sign out/.test(document.body.innerText), null, { timeout: 20000 });
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (/accesstoken/i.test(k)) { const v = JSON.parse(localStorage.getItem(k)); v.expiresOn = '1'; v.extendedExpiresOn = '1'; localStorage.setItem(k, JSON.stringify(v)); }
    window.__stop = true; localStorage.removeItem('__texts'); sessionStorage.clear();
  });
  // The page clock moves 25 h ahead: the 24 h refresh token limit has passed.
  await ctx.addInitScript(() => { const off = 25 * 3600e3, D = Date; class F extends D { constructor(...a) { if (a.length) super(...a); else super(D.now() + off); } static now() { return D.now() + off; } } window.Date = F; });
  state.mode = 'interaction'; state.counts = {}; state.offset = 25 * 3600;
  await page.reload();
  await page.waitForFunction(() => /Sign out/.test(document.body.innerText), null, { timeout: 20000 }).catch(() => {});
  const t = await texts(page);
  const i = t.findIndex((x) => APP_TEXT.test(x));
  check('expired: no app text before the redirect', t.slice(0, i === -1 ? t.length : i).every((x) => x === '' || /^Signing you in/.test(x)), JSON.stringify(t.slice(0, 4)));
  check('expired: one trip to Microsoft sign-in, no hidden frames', (state.counts.authorize ?? 0) === 1 && (state.counts.authorizeSilent ?? 0) === 0, JSON.stringify(state.counts));
  const u = new URL(page.url());
  check('expired: back on the same address', u.pathname + u.search + u.hash === DEEP, u.pathname + u.search + u.hash);
  await ctx.close();
}

// 5. Sign-in fails (Microsoft answers with an error): the Sign in button, no loop.
{
  const { ctx, page, state } = await fresh({ deny: true });
  await page.goto(`${ORIGIN}${DEEP}`);
  await page.waitForFunction(() => /Sign in with Microsoft/.test(document.body.innerText), null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(4000);
  const body = await page.evaluate(() => document.body.innerText);
  check('failed sign-in: Sign in button shown', /Sign in with Microsoft/.test(body), body.slice(0, 80));
  check('failed sign-in: no app content', !/Keyboard shortcuts|Sign out/.test(body));
  check('failed sign-in: one trip only (no loop)', (state.counts.authorize ?? 0) === 1, `authorize=${state.counts.authorize}`);
  check('failed sign-in: no API call', (state.counts.api ?? 0) === 0);
  await ctx.close();
}

await browser.close();
srv.close();
process.exit(bad ? 1 : 0);
