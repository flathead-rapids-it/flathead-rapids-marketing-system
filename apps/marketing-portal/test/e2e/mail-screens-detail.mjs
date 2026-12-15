/** Email detail screens. Run: OUT=/tmp/screens node test/e2e/mail-screens-detail.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['send-draft', `/mail/emails/view/?id=${IDS.SEND1}`],
  ['send-sent', `/mail/emails/view/?id=${IDS.SEND2}`],
  ['send-notfound', '/mail/emails/view/?id=missing'],
  ['send-old-address', `/mail/sends/view/?id=${IDS.SEND1}`],
]);
