/**
 * Real-browser check of the Feedback box and Settings > Feedback at phone (390) and desktop (1280) width.
 * Static build (NEXT_OUTPUT=export, dummy NEXT_PUBLIC_* values, API at https://api.test), fake Entra and a fake API (request interception).
 * Checks: the box opens by button, sends the right body (no tokens), shows a spinner then the success line, keeps the draft when the
 * send fails, the admin list opens an entry, saves an action, and no page scrolls sideways.
 *
 *   PORTAL_OUT=<path to out/> PORT=3077 PLAYWRIGHT_FROM=/tmp/pw/ CHROME=<chrome-headless-shell> node test/e2e/feedback-screens.mjs
 */
import { createRequire } from 'node:module';
import { serveStatic, makeEntra } from '../../e2e/harness.mjs';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url)('playwright-core');

const PORT = Number(process.env.PORT ?? 3077);
const ORIGIN = `http://localhost:${PORT}`;
const ID = '11111111-2222-4333-8444-555555555555';
const LONG = 'https://example.org/' + 'verylongwordwithoutspaces'.repeat(12);
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const json = (route, status, body) => route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });

const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok: !!ok, extra }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); };

const srv = await serveStatic();
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
try {
  for (const [size, w, h] of [['phone', 390, 844], ['desktop', 1280, 800]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w < 700, hasTouch: w < 700 });
    const state = { mode: 'ok', counts: {}, roles: ['admin'] };
    makeEntra(ctx, state);
    const sent = [];
    const actions = [];
    let failNext = true;
    await ctx.route('https://api.test/**', async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      if (u.pathname === '/identity/v1/feedback' && req.method() === 'POST') {
        if (failNext) { failNext = false; return json(route, 500, { code: 'INTERNAL', message: 'Something went wrong. Nothing was saved.' }); }
        await new Promise((r) => setTimeout(r, 600));
        sent.push({ body: JSON.parse(req.postData()), auth: req.headers().authorization });
        return json(route, 201, { id: ID });
      }
      if (u.pathname === '/identity/v1/feedback' && req.method() === 'GET') {
        return json(route, 200, { data: [{ id: ID, created_at: '2026-12-24T10:00:00Z', user_name: 'Pat Parent', user_email: 'pat@example.org', mood: 'good', message: `Great, but ${LONG} is too wide`, page_url: `/library/?asset=${ID}`, status: actions.length ? 'actioned' : 'new' }] });
      }
      if (u.pathname === `/identity/v1/feedback/${ID}` && req.method() === 'GET') {
        return json(route, 200, { data: { entry: { id: ID, created_at: '2026-12-24T10:00:00Z', user_oid: 'u1', user_name: 'Pat Parent', user_email: 'pat@example.org', user_roles: ['marketing_manager'], message: `Great, but ${LONG} is too wide`, mood: 'good', contact_ok: false, page_url: `/library/?asset=${ID}`, route: '/library/', context: { viewport: { w: 390, h: 800 }, pages: [{ path: LONG }] }, status: actions.length ? 'actioned' : 'new' }, actions: actions.map((a, i) => ({ id: `a${i}`, created_at: '2026-12-24T11:00:00Z', actor_type: 'user', actor_name: 'Test Owner', status: a.status, action_taken: a.action_taken ?? null, link: a.link ?? null })) } });
      }
      if (u.pathname === `/identity/v1/feedback/${ID}/actions` && req.method() === 'POST') { actions.push(JSON.parse(req.postData())); return json(route, 201, { id: 'act1' }); }
      return json(route, 200, { data: [], total: 0, needs_you: [], next_up: [], just_posted: [], pending_count: 0, truncated: false });
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 150)));
    const wide = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const signIn = async () => {
      for (let i = 0; i < 40; i++) {
        const t = await page.evaluate(() => document.body.innerText).catch(() => '');
        if (/Sign in with Microsoft/i.test(t)) await page.getByRole('button', { name: /sign in/i }).first().click().catch(() => {});
        if (/Skip to content/.test(t)) return true;
        await page.waitForTimeout(500);
      }
      return false;
    };

    await page.goto(`${ORIGIN}/today/?id=${ID}`);
    const ok0 = await signIn(); check(`${size}: signed in`, ok0, ok0 ? '' : (await page.evaluate(() => document.body.innerText)).slice(0, 200) + ' ' + page.url());
    await page.waitForTimeout(800);
    // Nothing opens by itself.
    check(`${size}: no box until asked`, (await page.locator('[role=dialog]').count()) === 0);

    // Open the box.
    if (size === 'phone') {
      await page.getByRole('button', { name: /^More/ }).click();
      await page.getByRole('button', { name: 'Send feedback' }).click();
    } else {
      await page.getByRole('button', { name: 'Send feedback' }).first().click();
    }
    const dlg = page.getByRole('dialog', { name: 'Send feedback' });
    await dlg.waitFor({ timeout: 8000 });
    check(`${size}: box opens`, true);
    await page.waitForTimeout(300);
    check(`${size}: text box has focus`, await page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA'));
    check(`${size}: contact box off`, !(await dlg.getByRole('checkbox').isChecked()));
    const small = await dlg.locator('button, input[type=checkbox], textarea').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 43.5 && e.getBoundingClientRect().height > 0 && e.type !== 'checkbox').map((e) => e.outerHTML.slice(0, 60)));
    check(`${size}: buttons are 44 px`, small.length === 0, small.join('|'));
    await dlg.getByRole('textbox').fill(`The filters are hard to find. ${LONG}`);
    await dlg.getByRole('button', { name: 'Good', exact: true }).click();
    check(`${size}: no sideways scroll with box open`, (await wide()) <= 0, String(await wide()));

    // First send fails: draft stays.
    await dlg.getByRole('button', { name: 'Send', exact: true }).click();
    await dlg.getByRole('alert').waitFor({ timeout: 8000 });
    check(`${size}: failed send keeps the draft`, (await dlg.getByRole('textbox').inputValue()).startsWith('The filters'));
    // Second send: spinner then success.
    await dlg.getByRole('button', { name: 'Send', exact: true }).click();
    check(`${size}: spinner while sending`, await dlg.locator('[aria-busy=true]').count() === 1);
    await dlg.getByRole('status').waitFor({ timeout: 8000 });
    check(`${size}: success line`, /Thanks/.test(await dlg.getByRole('status').innerText()));
    const b = sent[0]?.body;
    check(`${size}: body has message, mood, context`, b && b.mood === 'good' && b.contact_ok === false && b.context?.viewport?.w === w && b.context.page_url.includes(ID) && Array.isArray(b.context.clicks));
    check(`${size}: body has no token or user identity`, b && !/eyJ|Bearer/.test(JSON.stringify(b)) && !('user_oid' in b));
    check(`${size}: failed call was recorded`, b && b.context.api_failures.some((f) => f.method === 'POST' && f.path === '/identity/v1/feedback' && f.status === 500));
    await dlg.getByRole('button', { name: 'Close', exact: true }).first().click();

    // Palette on desktop.
    if (size === 'desktop') {
      await page.keyboard.press('Control+k');
      await page.getByRole('combobox', { name: 'Type a command' }).fill('feedback');
      check('desktop: palette lists Send feedback', await page.getByRole('option', { name: 'Send feedback' }).count() === 1);
      await page.getByRole('option', { name: 'Send feedback' }).click();
      await page.getByRole('dialog', { name: 'Send feedback' }).waitFor({ timeout: 8000 });
      check('desktop: palette opens the box', true);
      await page.keyboard.press('Escape');
      check('desktop: Escape closes it', await page.getByRole('dialog', { name: 'Send feedback' }).count() === 0);
    }

    // Admin page.
    await page.goto(`${ORIGIN}/settings/feedback/`);
    await page.getByText('Great, but').first().waitFor({ timeout: 15000 });
    check(`${size}: admin list shows entry and ID`, (await page.getByText('555555555555'.slice(-8).toUpperCase()).count()) > 0);
    check(`${size}: no sideways scroll on the list`, (await wide()) <= 0, String(await wide()));
    await page.getByRole('button', { name: /^Open feedback/ }).click();
    await page.getByText('Session details').waitFor({ timeout: 8000 });
    check(`${size}: opening an entry puts ?id= in the address`, page.url().includes(`id=${ID}`));
    await page.getByText('Session details').click();
    check(`${size}: no sideways scroll on the entry`, (await wide()) <= 0, String(await wide()));
    await page.getByLabel('Status').selectOption('actioned');
    await page.getByLabel(/What was done/).fill('Moved the filters');
    await page.getByLabel(/Link, for example/).fill('https://github.com/o/r/pull/7');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText('Moved the filters').first().waitFor({ timeout: 8000 });
    check(`${size}: action saved and shown`, actions[0]?.status === 'actioned' && actions[0].link === 'https://github.com/o/r/pull/7');
    check(`${size}: no sideways scroll after save`, (await wide()) <= 0, String(await wide()));
    await page.screenshot({ path: `${process.env.OUT ?? '/tmp'}/feedback-${size}.png` });
    check(`${size}: no page errors`, errors.length === 0, errors.join('|'));
    await ctx.close();
  }
} finally {
  await browser.close();
  srv.close();
}
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length} of ${results.length} checks passed`);
process.exit(bad.length ? 1 : 0);
