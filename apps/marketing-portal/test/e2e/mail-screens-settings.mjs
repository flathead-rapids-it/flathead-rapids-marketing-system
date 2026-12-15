/** Settings screens. Run: OUT=/tmp/screens node test/e2e/mail-screens-settings.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['settings', '/mail/settings/'],
  ['settings-notdeployed', '/mail/settings/', 'down'],
]);
