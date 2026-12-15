/** Reports screens. Run: OUT=/tmp/screens node test/e2e/mail-screens-reports.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['reports', '/mail/reports/'],
  ['report', `/mail/reports/view/?id=${IDS.SEND2}`],
  ['report-notfound', '/mail/reports/view/?id=missing'],
]);
