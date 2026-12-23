// Real-browser harness: portal static build + fake Entra + fake API. Usage: node harness.mjs <scenario> [--base URL]
import { createRequire } from 'node:module';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url)('playwright-core');
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.env.PORTAL_OUT;
const PORT = Number(process.env.PORT ?? 3055);
const ORIGIN = `http://localhost:${PORT}`;
const TENANT = '11111111-1111-1111-1111-111111111111';
const CLIENT = '22222222-2222-2222-2222-222222222222';
const LOGIN = 'https://login.microsoftonline.com';
const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const jwt = (claims) => `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.sig`;

export function serveStatic() {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.woff2': 'font/woff2' };
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, ORIGIN).pathname);
    let f = path.join(OUT, p);
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f)) f = path.join(OUT, '404.html');
    res.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((r) => srv.listen(PORT, () => r(srv)));
}

/** mode: what Entra does for a refresh/silent request: ok | interaction | timeout | fail */
export function makeEntra(ctx, state) {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  const nonces = new Map();
  ctx.route(`${LOGIN}/**`, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    state.counts.entra = (state.counts.entra ?? 0) + 1;
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (u.pathname.endsWith('openid-configuration')) {
      return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({
        authorization_endpoint: `${LOGIN}/${TENANT}/oauth2/v2.0/authorize`, token_endpoint: `${LOGIN}/${TENANT}/oauth2/v2.0/token`,
        end_session_endpoint: `${LOGIN}/${TENANT}/oauth2/v2.0/logout`, issuer: `${LOGIN}/${TENANT}/v2.0`, jwks_uri: `${LOGIN}/${TENANT}/discovery/v2.0/keys`,
        tenant_region_scope: 'NA', cloud_instance_name: 'microsoftonline.com', cloud_graph_host_name: 'graph.windows.net', msgraph_host: 'graph.microsoft.com',
      }) });
    }
    if (u.pathname.endsWith('/authorize')) {
      state.counts.authorize = (state.counts.authorize ?? 0) + 1;
      const q = u.searchParams;
      const silent = q.get('prompt') === 'none' || q.get('prompt') === 'no_session';
      if (silent) state.counts.authorizeSilent = (state.counts.authorizeSilent ?? 0) + 1;
      nonces.set(q.get('state'), q.get('nonce'));
      state.lastNonce = q.get('nonce');
      const ru = q.get('redirect_uri'); const st = q.get('state');
      if (!silent && state.deny) return route.fulfill({ status: 302, headers: { location: `${ru}#error=access_denied&error_description=denied&state=${encodeURIComponent(st)}` }, body: '' });
      if (silent && state.mode === 'timeout') return; // never answers
      if (silent && state.mode === 'fail') return route.abort('failed');
      if (silent && state.mode === 'interaction')
        return route.fulfill({ status: 302, headers: { location: `${ru}#error=login_required&error_description=AADSTS50058&state=${encodeURIComponent(st)}` }, body: '' });
      return route.fulfill({ status: 302, headers: { location: `${ru}#code=fakecode.${encodeURIComponent(q.get('nonce'))}&client_info=${b64({ uid: 'u1', utid: TENANT })}&state=${encodeURIComponent(st)}` }, body: '' });
    }
    if (u.pathname.endsWith('/token')) {
      state.counts.token = (state.counts.token ?? 0) + 1;
      const body = new URLSearchParams(req.postData() ?? '');
      const grant = body.get('grant_type');
      if (grant === 'refresh_token') {
        state.counts.refresh = (state.counts.refresh ?? 0) + 1;
        if (state.mode === 'interaction') return route.fulfill({ status: 400, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({ error: 'invalid_grant', error_description: 'AADSTS700084: refresh token expired', suberror: 'bad_token' }) });
        if (state.mode === 'timeout') return;
        if (state.mode === 'fail') return route.abort('failed');
      }
      const nonce = decodeURIComponent((body.get('code') ?? '').split('.')[1] ?? '') || state.lastNonce;
      const now = Math.floor(Date.now() / 1000) + (state.offset ?? 0);
      const idt = jwt({ aud: CLIENT, iss: `${LOGIN}/${TENANT}/v2.0`, iat: now, nbf: now, exp: now + 3600, nonce, oid: 'u1', sub: 's1', tid: TENANT, ver: '2.0', preferred_username: 'owner@example.test', name: 'Test Owner', roles: state.roles ?? ['marketing_manager'] });
      return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({
        token_type: 'Bearer', scope: `api://${CLIENT}/access_as_user openid profile`, expires_in: state.expiresIn ?? 3600, ext_expires_in: 3600,
        access_token: jwt({ aud: `api://${CLIENT}`, exp: now + (state.expiresIn ?? 3600) }), refresh_token: 'rt-' + Math.random().toString(36).slice(2), id_token: idt,
        client_info: b64({ uid: 'u1', utid: TENANT }) }) });
    }
    return route.fulfill({ status: 200, headers: cors, body: '' });
  });
}

export function makeApi(ctx, state) {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  ctx.route('https://api.test/**', (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    state.counts.api = (state.counts.api ?? 0) + 1;
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({ data: [], total: 0, needs_you: [], next_up: [], just_posted: [], pending_count: 0, truncated: false, version: 'v' }) });
  });
}

// Counts long main-thread tasks (>=200 ms) in every frame, and the biggest.
export const LONGTASK_INIT = `
window.__lt = { n: 0, max: 0, total: 0 };
try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { window.__lt.n++; window.__lt.total += e.duration; window.__lt.max = Math.max(window.__lt.max, e.duration); } }).observe({ type: 'longtask', buffered: true }); } catch {}
`;

export async function run(scenario, opts = {}) {
  const srv = await serveStatic();
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext();
  const state = { mode: 'ok', counts: {}, expiresIn: 3600, offset: 0 };
  makeEntra(ctx, state); makeApi(ctx, state);
  await ctx.addInitScript(LONGTASK_INIT);
  const page = await ctx.newPage(); page.on('console', (m) => {  }); page.on('framenavigated', (f) => { if (process.env.LOGREQ && f === page.mainFrame()) console.error('NAV', f.url().slice(0,100)); }); page.on('pageerror', (e) => console.error('PAGEERROR', String(e).slice(0,200))); page.on('request', (r) => { if (process.env.LOGREQ && (r.url().includes('login.microsoftonline') || r.isNavigationRequest())) console.error('REQ', r.method(), r.url().slice(0,110)); if (false) console.error('API', r.method(), r.url().slice(16)); });
  let maxFrames = 1, maxDepth = 0, sample = '';
  const watch = setInterval(() => { const fr = page.frames(); maxFrames = Math.max(maxFrames, fr.length); for (const f of fr) { let d = 0, p = f; while (p.parentFrame()) { d++; p = p.parentFrame(); } if (d > maxDepth) { maxDepth = d; sample = f.url().slice(0, 120); } } }, 100);
  const out = { scenario };
  try {
    // 1. Sign in for real (redirect flow against the fake Entra).
    await page.goto(`${ORIGIN}/library/`);
    await page.waitForFunction(() => document.body.innerText.length > 0, null, { timeout: 15000 }).catch(() => {});
    for (let i = 0; i < 40; i++) { // wait until signed in (menu visible) or sign-in screen
      const t = await page.evaluate(() => document.body.innerText).catch(() => '');
      if (/Sign in/i.test(t) && !/Today/.test(t)) { await page.getByRole('button', { name: /sign in/i }).first().click().catch(() => {}); }
      if (/owner@example|Test Owner|Library/.test(t)) break;
      await page.waitForTimeout(500);
    }
    const bt = await page.evaluate(() => document.body.innerText); out.signedIn = /Test Owner|Library/.test(bt); out.loginBody = bt.slice(0,150).replace(/\n/g,' | '); out.loginUrl = page.url(); out.keys = await page.evaluate(() => Object.keys(localStorage).filter(k=>/accesstoken/i.test(k)).map(k=>k.slice(0,200)+' => '+localStorage.getItem(k).slice(0,300)));
    // 2. Absence: make every stored access token expired, then Entra answers per mode, and come back.
    await page.evaluate(() => {
      for (const k of Object.keys(localStorage)) {
        if (/accesstoken/i.test(k)) { const v = JSON.parse(localStorage.getItem(k)); v.expiresOn = '1'; v.extendedExpiresOn = '1'; localStorage.setItem(k, JSON.stringify(v)); }
        if (/idtoken/i.test(k)) { /* keep account */ }
      }
    });
    state.mode = scenario; state.counts = {};
    state.offset = 25 * 3600;
    await ctx.addInitScript(() => { const off = 25 * 3600e3, D = Date; class F extends D { constructor(...a) { if (a.length) super(...a); else super(D.now() + off); } static now() { return D.now() + off; } } window.Date = F; });
    const t0 = Date.now();
    await page.reload();
    const samples = [];
    for (let i = 0; i < (opts.seconds ?? 30); i++) {
      await page.waitForTimeout(1000);
      const s = await Promise.race([
        page.evaluate(() => ({ lt: window.__lt, frames: window.frames.length })).catch((e) => ({ err: String(e).slice(0, 80) })),
        new Promise((r) => setTimeout(() => r({ unresponsive: true }), 3000)),
      ]);
      samples.push({ t: Math.round((Date.now() - t0) / 1000), ...s, counts: { ...state.counts }, url: page.url().slice(0, 60) });
    }
    out.samples = samples.filter((_, i) => i % 5 === 4 || i < 3).map(s=>JSON.stringify(s));
    out.final = samples.at(-1);
    out.maxFrames = maxFrames; out.maxDepth = maxDepth; out.deepestUrl = sample;
    out.bodyEnd = (await page.evaluate(() => document.body.innerText).catch(() => '')).slice(0, 200).replace(/\n/g, ' | ');
  } finally {
    clearInterval(watch);
    await browser.close(); srv.close();
  }
  return out;
}

  