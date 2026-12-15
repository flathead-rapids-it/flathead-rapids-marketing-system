/** Settings screens. Run: OUT=/tmp/screens node test/e2e/mail-screens-settings.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['settings', '/mail/settings/'],
  ['settings-sending', '/mail/settings/?tab=sending'],
  ['settings-club', '/mail/settings/?tab=club'],
  ['settings-admin', '/mail/settings/?tab=admin'],
  ['settings-unknown-tab', '/mail/settings/?tab=nope'],
  ['settings-notdeployed', '/mail/settings/', 'down'],
]);
