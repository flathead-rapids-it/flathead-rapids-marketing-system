/** Create flow screens. Run: OUT=/tmp/screens node test/e2e/mail-screens-compose.mjs http://localhost:3111. See mail-screens-lib.mjs. */
import { IDS, runScreens } from './mail-screens-lib.mjs';

await runScreens([
  ['wizard-type', '/mail/sends/new/'],
  ['wizard-message', '/mail/sends/new/?step=message&type=marketing'],
  ['wizard-audience', `/mail/sends/new/?step=audience&type=marketing&content=${IDS.CV1}&sender=${IDS.SND1}&aud=group:${IDS.G1}`],
  ['wizard-name', `/mail/sends/new/?step=name&type=marketing&content=${IDS.CV1}&sender=${IDS.SND1}&aud=group:${IDS.G1}`],
]);
