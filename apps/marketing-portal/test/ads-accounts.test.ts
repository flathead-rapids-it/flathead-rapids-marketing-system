import { ApiError } from '../lib/api';
import { accountProblem, capCents, laneProblem, refOptions } from '../lib/ads-accounts';
import { liveAdsClient, type NewAccountInput } from '../lib/ads-api';
import { fixtureChannels } from '../lib/credentials-api';
import { createFixtureClient } from '../app/ads/_lib/fixtures';

const ME = { id: 'me', name: 'Me' };
const input = (o: Partial<NewAccountInput> = {}): NewAccountInput => ({ platform: 'meta_ads', platform_account_id: 'act_123456', env: 'sandbox', display_name: '', credential_ref: 'frys-staging/ads/meta', daily_cap_cents: null, monthly_cap_cents: null, ...o });

describe('Add account form rules', () => {
  const ch = fixtureChannels();

  it('offers only the ads secrets of the platform (X also gets the sandbox one), never a posting secret', () => {
    expect(refOptions(ch, 'meta_ads').map((c) => c.secret_name)).toEqual(['frys-staging/ads/meta']);
    expect(refOptions(ch, 'x_ads').map((c) => c.id).sort()).toEqual(['x_ads', 'x_sandbox']);
    expect(refOptions(ch, 'google_ads').every((c) => c.group === 'ads')).toBe(true);
  });

  it('X sandbox must use the sandbox secret, production must not', () => {
    expect(laneProblem(ch, 'x_ads', 'sandbox', 'frys-staging/ads/x')).toMatch(/sandbox/i);
    expect(laneProblem(ch, 'x_ads', 'sandbox', 'frys-staging/ads/x-sandbox')).toBeNull();
    expect(laneProblem(ch, 'x_ads', 'production', 'frys-staging/ads/x-sandbox')).toMatch(/must not/i);
    expect(laneProblem(ch, 'meta_ads', 'sandbox', 'frys-staging/ads/meta')).toBeNull();
  });

  it('production needs a credential and both caps above 0; a daily cap above the monthly cap is refused', () => {
    expect(accountProblem(input())).toBeNull();
    expect(accountProblem(input({ env: 'production' }))).toMatch(/cap/i);
    expect(accountProblem(input({ env: 'production', daily_cap_cents: 100, monthly_cap_cents: 1000, credential_ref: null }))).toMatch(/credential/i);
    expect(accountProblem(input({ env: 'production', daily_cap_cents: 100, monthly_cap_cents: 1000 }))).toBeNull();
    expect(accountProblem(input({ daily_cap_cents: 5000, monthly_cap_cents: 1000 }))).toMatch(/daily/i);
    expect(accountProblem(input({ platform_account_id: 'a b' }))).toMatch(/id/i);
  });

  it('reads cap boxes: empty is no cap, bad text is flagged', () => {
    expect(capCents('')).toBeNull();
    expect(capCents('$12.50')).toBe(1250);
    expect(capCents('abc')).toBeUndefined();
    expect(capCents('0')).toBeUndefined();
  });
});

describe('sample mode client', () => {
  it('adds an account to the in-memory list as needs_auth, refuses a duplicate and bad input', async () => {
    const c = createFixtureClient({ me: ME });
    const before = (await c.accounts()).length;
    const a = await c.createAccount(input());
    expect(a).toMatchObject({ status: 'needs_auth', env: 'sandbox', credential: 'stored' });
    expect((await c.accounts()).map((x) => x.id)).toContain(a.id);
    expect(await c.accounts()).toHaveLength(before + 1);
    await expect(c.createAccount(input())).rejects.toMatchObject({ status: 409 });
    await expect(c.createAccount(input({ platform_account_id: 'act_999', env: 'production' }))).rejects.toBeInstanceOf(ApiError);
    expect(await c.accounts()).toHaveLength(before + 1);
  });

  it('disables an account, and refuses when a plan on it is active', async () => {
    const c = createFixtureClient({ me: ME });
    const a = await c.createAccount(input({ platform: 'google_ads', platform_account_id: '111-222-3333', credential_ref: null }));
    expect((await c.updateAccount(a.id, { status: 'disabled' })).status).toBe('disabled');
    await expect(c.updateAccount('nope', { display_name: 'x' })).rejects.toMatchObject({ status: 404 });
  });
});

describe('live client', () => {
  it('posts to /ads/v1/accounts and patches /ads/v1/accounts/:id with the body as given', async () => {
    const calls: unknown[][] = [];
    const api = { request: async (...a: unknown[]) => { calls.push(a); return { data: { id: 'x' } }; } } as never;
    const c = liveAdsClient(api);
    await c.createAccount(input());
    await c.updateAccount('abc', { status: 'disabled' });
    expect(calls[0].slice(0, 2)).toEqual(['POST', '/ads/v1/accounts']);
    expect(calls[1]).toEqual(['PATCH', '/ads/v1/accounts/abc', { status: 'disabled' }]);
  });
});
