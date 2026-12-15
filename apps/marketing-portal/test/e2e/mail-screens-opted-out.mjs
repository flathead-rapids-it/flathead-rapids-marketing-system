/** Opted out (PR 2 moves these cases to people-opted-out.mjs and deletes this file) screens. Run: OUT=/tmp/screens node test/e2e/mail-screens-opted-out.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['suppressions', '/mail/suppressions/'],
  ['suppression', `/mail/suppressions/view/?id=${IDS.SUP1}`],
  ['suppression-notfound', '/mail/suppressions/view/?id=missing'],
]);
