/** Reports screens. Run: OUT=/tmp/screens node test/e2e/mail-screens-reports.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['reports', '/mail/reports/'],
  ['reports-90d', '/mail/reports/?range=90d'],
  ['reports-problems', '/mail/reports/?tab=problems'],
  ['report', `/mail/reports/view/?id=${IDS.SEND2}`],
  ['report-people', `/mail/reports/view/?id=${IDS.SEND2}&tab=people`],
  ['report-links', `/mail/reports/view/?id=${IDS.SEND2}&tab=links`],
  ['report-notfound', '/mail/reports/view/?id=missing'],
]);
