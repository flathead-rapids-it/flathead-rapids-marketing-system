/** Emails list screens. Run: OUT=/tmp/screens node test/e2e/mail-screens-emails.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['emails', '/mail/emails/'],
  ['emails-drafts', '/mail/emails/?tab=drafts'],
  ['emails-calendar', '/mail/emails/?view=calendar&month=2026-12'],
  ['emails-calendar-day', '/mail/emails/?view=calendar&month=2026-12&day=2026-12-20'],
  ['sends-old-address', '/mail/sends/?status=draft'],
]);
