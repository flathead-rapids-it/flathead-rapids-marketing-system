import { createFixtureCredentials, fixtureChannels, liveCredentialsClient } from '../lib/credentials-api';
import { credChip, whenText } from '../components/credentials/credentials-view';

describe('liveCredentialsClient', () => {
  it('uses the credentials routes, with the value only in the PUT body', async () => {
    const calls: Array<[string, string, unknown]> = [];
    const api = { request: async (m: string, p: string, b?: unknown) => { calls.push([m, p, b]); return { data: { result: {}, credential: {} } } as never; } };
    const c = liveCredentialsClient(api as never);
    await c.list();
    await c.setField('meta_ads', 'system_user_token', 'v');
    await c.check('x_sandbox');
    expect(calls).toEqual([
      ['GET', '/ads/v1/credentials', undefined],
      ['PUT', '/ads/v1/credentials/meta_ads/fields/system_user_token', { value: 'v' }],
      ['POST', '/ads/v1/credentials/x_sandbox/check', {}],
    ]);
  });
});

describe('platform sign-in', () => {
  it('startGrant posts to the authorize route with an empty body and returns only the URL', async () => {
    const calls: Array<[string, string, unknown]> = [];
    const api = { request: async (m: string, p: string, b?: unknown) => { calls.push([m, p, b]); return { data: { url: 'https://www.amazon.com/ap/oa?x=1' } } as never; } };
    expect(await liveCredentialsClient(api as never).startGrant('amazon')).toBe('https://www.amazon.com/ap/oa?x=1');
    expect(calls).toEqual([['POST', '/ads/v1/credentials/amazon/authorize', {}]]);
  });
  it('the sample client cannot sign in, and no sample card shows a return URL', async () => {
    const c = createFixtureCredentials();
    await expect(c.startGrant('amazon')).rejects.toMatchObject({ status: 503 });
    expect((await c.list()).every((r) => !r.grant)).toBe(true);
  });
});

describe('sample-data client', () => {
  it('starts with one working, one expired and the rest not set, and covers every channel', async () => {
    const rows = await createFixtureCredentials().list();
    expect(rows.map((r) => r.id)).toEqual(['meta_ads', 'google_ads', 'tiktok_ads', 'x_ads', 'x_sandbox', 'amazon_ads', 'meta_publisher', 'youtube_oauth']);
    expect(rows.find((r) => r.id === 'meta_publisher')).toMatchObject({ set: true, status: 'ok' });
    expect(rows.find((r) => r.id === 'meta_ads')).toMatchObject({ set: true, status: 'needs_auth' });
    expect(rows.filter((r) => !r.set)).toHaveLength(6);
  });

  it('a write marks the field stored, resets status, and the value is nowhere in the state', async () => {
    const c = createFixtureCredentials({ id: 'a', name: 'Ana' }, () => new Date('2026-12-24T12:00:00Z'));
    let ch = await c.setField('meta_ads', 'system_user_token', 'SENTINEL-value');
    expect(ch).toMatchObject({ status: 'unchecked', changed_by: { name: 'Ana' }, changed_at: '2026-12-24T12:00:00.000Z' });
    expect(JSON.stringify(await c.list())).not.toContain('SENTINEL');
    expect((await c.check('meta_ads')).result.status).toBe('ok');
    ch = await c.setField('tiktok_ads', 'app_id', 'x');
    expect(ch.set).toBe(false); // other required fields are still missing
    expect((await c.check('tiktok_ads')).result.status).toBe('error');
    await expect(c.setField('tiktok_ads', 'nope', 'x')).rejects.toMatchObject({ status: 404 });
    await expect(c.setField('tiktok_ads', 'app_id', '  ')).rejects.toMatchObject({ status: 400 });
  });

  it('keeps separate state per client and does not share fixtures between calls', async () => {
    const a = createFixtureCredentials(); const b = createFixtureCredentials();
    await a.setField('x_ads', 'consumer_key', 'k');
    expect((await b.list()).find((r) => r.id === 'x_ads')!.fields[0].present).toBe(false);
    expect(fixtureChannels().find((r) => r.id === 'x_ads')!.fields[0].present).toBe(false);
  });
});

describe('words', () => {
  it('not set wins over the check status, and every chip carries a symbol as well as colour', () => {
    expect(credChip('ok', false).text).toBe('○ Not set');
    expect(credChip('ok', true).text).toMatch(/^✓/);
    expect(credChip('needs_auth', true).text).toMatch(/^✕/);
    expect(credChip('unchecked', true).text).toMatch(/^\?/);
  });
  it('whenText says never for missing or bad dates', () => {
    expect(whenText(null)).toBe('never');
    expect(whenText('nonsense')).toBe('never');
    expect(whenText('2026-12-24T12:00:00Z')).not.toBe('never');
  });
});
