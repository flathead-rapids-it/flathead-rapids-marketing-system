/** Overview screens. Run: OUT=/tmp/screens node test/e2e/mail-screens-overview.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['hub', '/mail/'],
]);
