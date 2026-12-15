/** Create flow screens. Run: OUT=/tmp/screens node test/e2e/mail-screens-compose.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['email-start', '/mail/emails/new/'],
  ['email-start-template', `/mail/emails/new/?template=${IDS.C1}&date=2026-12-20`],
  ['email-start-blank', '/mail/emails/new/?template=blank'],
  ['email-start-past', `/mail/emails/new/?from=${IDS.SEND2}`],
  ['email-checklist', `/mail/emails/edit/?id=${IDS.SEND1}`],
  ['email-checklist-subject', `/mail/emails/edit/?id=${IDS.SEND1}&step=subject`],
  ['email-checklist-notfound', '/mail/emails/edit/?id=missing'],
  ['email-old-address', `/mail/sends/new/?content=${IDS.C1}`],
]);
