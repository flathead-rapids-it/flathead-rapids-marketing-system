/** Templates screens. Run: OUT=/tmp/screens node test/e2e/mail-screens-templates.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['templates', '/mail/templates/'],
  ['templates-messages', '/mail/templates/?view=messages'],
  ['layout', `/mail/templates/edit/?id=${IDS.T1}`],
  ['layout-desktop-preview', `/mail/templates/edit/?id=${IDS.T2}&size=desktop`],
  ['layout-notfound', '/mail/templates/edit/?id=missing'],
  ['message', `/mail/messages/edit/?id=${IDS.C1}&layout=${IDS.T1}`],
  ['message-notfound', '/mail/messages/edit/?id=missing'],
]);
