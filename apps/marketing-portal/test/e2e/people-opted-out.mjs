/** Opted out screens (under People). Run: OUT=/tmp/screens node test/e2e/people-opted-out.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['opted-out', '/people/opted-out/'],
  ['opted-out-view', `/people/opted-out/view/?id=${IDS.SUP1}`],
  ['opted-out-notfound', '/people/opted-out/view/?id=missing'],
]);
