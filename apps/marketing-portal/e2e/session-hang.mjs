// Real-browser check for "this page is not responding" after a long absence.
// Not part of CI (needs Chromium + playwright-core). Run:
//   NEXT_OUTPUT=export NEXT_PUBLIC_ENTRA_TENANT_ID=11111111-1111-1111-1111-111111111111 \
//   NEXT_PUBLIC_ENTRA_CLIENT_ID=22222222-2222-2222-2222-222222222222 NEXT_PUBLIC_API_URL=https://api.test npx next build
//   PORTAL_OUT=$PWD/out CHROME=/path/to/chrome PLAYWRIGHT_FROM=/path/to/node_modules/x.js node e2e/session-hang.mjs
// It signs in against a fake Microsoft (all login.microsoftonline.com calls are stubbed), moves the page clock 25 h ahead
// (the refresh token is past its 24 h limit), reloads, and lets the fake Microsoft answer each way.
import { run } from './harness.mjs';

const limits = {
  // Microsoft says "sign in again": one redirect, no hidden frames, no request storm.
  interaction: (r) => [
    [r.maxFrames <= 1, `frames ${r.maxFrames} (must be 1: no hidden iframes)`],
    [(r.final.counts.authorizeSilent ?? 0) === 0, `silent authorize calls ${r.final.counts.authorizeSilent}`],
    [(r.final.counts.authorize ?? 0) <= 1, `authorize calls ${r.final.counts.authorize} (one sign-in redirect)`],
    [r.final.counts.entra <= 8, `Microsoft requests ${r.final.counts.entra}`],
  ],
  // Microsoft never answers: the call is cut off, nothing piles up.
  timeout: (r) => [
    [r.maxFrames <= 1, `frames ${r.maxFrames}`],
    [r.final.counts.entra <= 6, `Microsoft requests ${r.final.counts.entra}`],
  ],
  // Network failure: bounded retries, then stop.
  fail: (r) => [
    [r.maxFrames <= 1, `frames ${r.maxFrames}`],
    [r.final.counts.entra <= 16, `Microsoft requests ${r.final.counts.entra}`],
  ],
  ok: (r) => [
    [r.maxFrames <= 1, `frames ${r.maxFrames}`],
    [r.final.counts.refresh <= 2, `refresh calls ${r.final.counts.refresh}`],
  ],
};

let bad = 0;
for (const [mode, check] of Object.entries(limits)) {
  const r = await run(mode, { seconds: Number(process.env.SECONDS ?? 25) });
  const longest = r.final.lt.max;
  const rows = [...check(r), [longest < 500, `longest main-thread task ${Math.round(longest)} ms (must be < 500)`]];
  for (const [pass, msg] of rows) {
    if (!pass) bad++;
    console.log(`${pass ? 'PASS' : 'FAIL'} [${mode}] ${msg}`);
  }
}
process.exit(bad ? 1 : 0);
