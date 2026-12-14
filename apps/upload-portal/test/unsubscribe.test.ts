import { readFileSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const mockFetch = jest.fn();
const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data }) });
const fail = (status: number) => ({ ok: false, status, json: async () => ({ code: 'X', message: 'ignored' }) });

async function lib() {
  jest.resetModules();
  process.env.NEXT_PUBLIC_API_URL = 'https://api.example.test/';
  return import('../lib/unsubscribe');
}

beforeEach(() => {
  mockFetch.mockReset();
  (global as any).fetch = mockFetch;
});

describe('unsubscribe calls', () => {
  it('GET loads the view with no sign-in, no cookies and no referrer, and the token is URL-encoded', async () => {
    const { loadView } = await lib();
    mockFetch.mockResolvedValue(ok({ address_masked: 'j***@example.com', state: 'subscribed', can_undo: false }));
    await loadView('k1.abc/def.ghi');
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://api.example.test/mail/v1/public/unsubscribe/k1.abc%2Fdef.ghi');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('omit');
    expect(init.referrerPolicy).toBe('no-referrer');
    expect(init.headers).toBeUndefined();
  });

  it('opt-out posts the reason, and the words only for "other"', async () => {
    const { optOut } = await lib();
    mockFetch.mockResolvedValue(ok({ state: 'unsubscribed' }));
    await optOut('t', 'too_many', 'ignored words');
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ reason_code: 'too_many' });
    await optOut('t', 'other', '  moved  ');
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({ reason_code: 'other', reason_text: 'moved' });
    expect(mockFetch.mock.calls[1][0]).toMatch(/\/opt-out$/);
    expect(mockFetch.mock.calls[1][1].headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('undo posts to /undo', async () => {
    const { undo } = await lib();
    mockFetch.mockResolvedValue(ok({ state: 'subscribed', undone: true }));
    await undo('t');
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/undo$/);
    expect(mockFetch.mock.calls[0][1].method).toBe('POST');
  });

  it.each([
    [404, 'invalid'],
    [429, 'busy'],
    [503, 'closed'],
    [500, 'other'],
  ])('status %s becomes a plain message of kind %s', async (status, kind) => {
    const { loadView } = await lib();
    mockFetch.mockResolvedValue(fail(status));
    await expect(loadView('t')).rejects.toMatchObject({ kind });
    await loadView('t').catch((e) => expect(e.message).not.toMatch(/X|ignored|\d{3}/));
  });

  it('a network failure says so', async () => {
    const { loadView } = await lib();
    mockFetch.mockRejectedValue(new TypeError('failed'));
    await expect(loadView('t')).rejects.toMatchObject({ kind: 'network' });
  });

  it('without an API address it says the page is not set up, and calls nothing', async () => {
    jest.resetModules();
    delete process.env.NEXT_PUBLIC_API_URL;
    const { loadView } = await import('../lib/unsubscribe');
    await expect(loadView('t')).rejects.toMatchObject({ kind: 'closed' });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('the page', () => {
  const page = read('app/unsubscribe/page.tsx');
  const view = read('app/unsubscribe/UnsubscribeView.tsx');

  it('is public: no sign-in provider, no maintenance gate, no search engines, no referrer', () => {
    expect(page).not.toMatch(/AuthProvider|MaintenanceGate|web-auth/);
    expect(page).toContain('index: false');
    expect(page).toContain("referrer: 'no-referrer'");
  });

  it('opening it never posts: the only call on load is loadView', () => {
    expect(view).toMatch(/loadView\(token\)/);
    const onLoad = view.slice(view.indexOf('const load = useCallback'), view.indexOf('useEffect(() => { void load()'));
    expect(onLoad).not.toMatch(/optOut|undo\(/);
  });

  it('has no third-party resource, no max width, and no consent text', () => {
    expect(view + page).not.toMatch(/https?:\/\//);
    expect(view + page).not.toMatch(/max-w-/);
    expect(view + page).not.toMatch(/consent/i);
  });

  it('builds as unsubscribe/index.html so the CloudFront folder rule finds it', () => {
    expect(read('next.config.mjs')).toContain('trailingSlash: true');
  });
});
