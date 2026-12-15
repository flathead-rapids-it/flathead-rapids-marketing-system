/** Templates screens. Run: OUT=/tmp/screens node test/e2e/mail-screens-templates.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['templates', '/mail/templates/'],
  ['templates-starters', '/mail/templates/?tab=starters'],
  ['templates-new', '/mail/templates/?new=1'],
  ['templates-search', '/mail/templates/?q=december&archived=1'],
  ['layouts', '/mail/templates/layouts/'],
  ['layout', `/mail/templates/layout/?id=${IDS.T1}`],
  ['layout-desktop-preview', `/mail/templates/layout/?id=${IDS.T2}&size=desktop`],
  ['layout-notfound', '/mail/templates/layout/?id=missing'],
  ['template', `/mail/templates/design/?id=${IDS.C1}&layout=${IDS.T1}`],
  ['template-phone-preview', `/mail/templates/design/?id=${IDS.C1}&layout=${IDS.T1}&preview=1`],
  ['template-notfound', '/mail/templates/design/?id=missing'],
  // The old addresses are stubs: they must still draw (they move on in the browser).
  ['old-message-stub', `/mail/messages/edit/?id=${IDS.C1}`],
  ['old-layout-stub', `/mail/templates/edit/?id=${IDS.T1}`],
]);
