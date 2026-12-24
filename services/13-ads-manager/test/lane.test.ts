// Lane check (M4): sandbox accounts use the sandbox secret, production accounts do not. Names only, no secret.
import { laneRefProblem } from '../src/credentials/lane';

const names = { meta: 'frys/ads/meta', x: 'frys/ads/x', 'x-sandbox': 'frys/ads/x-sandbox', google: 'frys/ads/google' };
const acct = (platform: string, env: string, credential_ref: string | null) => ({ platform, env, credential_ref });

describe('laneRefProblem', () => {
  it('accepts the right pairing in both lanes', () => {
    expect(laneRefProblem(acct('x_ads', 'sandbox', 'frys/ads/x-sandbox'), names)).toBeNull();
    expect(laneRefProblem(acct('x_ads', 'production', 'frys/ads/x'), names)).toBeNull();
  });
  it('refuses a sandbox account that points at the production secret, or at nothing', () => {
    expect(laneRefProblem(acct('x_ads', 'sandbox', 'frys/ads/x'), names)).toMatch(/sandbox secret/);
    expect(laneRefProblem(acct('x_ads', 'sandbox', null), names)).toMatch(/sandbox secret/);
  });
  it('refuses a production account that points at the sandbox secret or any other secret', () => {
    expect(laneRefProblem(acct('x_ads', 'production', 'frys/ads/x-sandbox'), names)).toMatch(/production secret/);
    expect(laneRefProblem(acct('x_ads', 'production', 'frys/ads/meta'), names)).toMatch(/production secret/);
  });
  it('leaves platforms with no sandbox secret alone', () => {
    expect(laneRefProblem(acct('google_ads', 'sandbox', 'frys/ads/google'), names)).toBeNull();
    expect(laneRefProblem(acct('meta_ads', 'production', 'frys/ads/meta'), names)).toBeNull();
  });
});
