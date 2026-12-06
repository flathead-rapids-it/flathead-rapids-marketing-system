import { ApiError, completeUpload, createSession, requestUpload } from '../lib/api';

const mockFetch = jest.fn();

beforeEach(() => {
  mockFetch.mockReset();
  (global as any).fetch = mockFetch;
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const fail = (status: number, body: unknown) => ({ ok: false, status, json: async () => body });
const lastCall = () => {
  const [url, init] = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
  return { url: url as string, init: init as RequestInit & { headers: Record<string, string> } };
};

describe('bearer token', () => {
  it('createSession sends no Authorization header when anonymous', async () => {
    mockFetch.mockResolvedValue(ok({ id: 's1', user_id: null }));
    await createSession({});
    expect(lastCall().init.headers).not.toHaveProperty('Authorization');
  });

  it('createSession sends the bearer token when signed in', async () => {
    mockFetch.mockResolvedValue(ok({ id: 's1', user_id: 'u1' }));
    await createSession({ event: 'Game' }, 'abc.def.ghi');
    expect(lastCall().init.headers.Authorization).toBe('Bearer abc.def.ghi');
    expect(lastCall().init.headers['Content-Type']).toBe('application/json');
  });

  it('requestUpload and completeUpload forward the token too', async () => {
    mockFetch.mockResolvedValue(ok({}));
    await requestUpload('s1', { name: 'a.jpg', mime_type: 'image/jpeg', size_bytes: 10 }, 'tok');
    expect(lastCall().init.headers.Authorization).toBe('Bearer tok');
    expect(lastCall().url).toMatch(/\/uploads\/s1\/files$/);

    await completeUpload('s1', 'f1', 'tok');
    expect(lastCall().init.headers.Authorization).toBe('Bearer tok');
    expect(lastCall().url).toMatch(/\/uploads\/s1\/files\/f1\/complete$/);
  });

  it('does not send an empty token as a header', async () => {
    mockFetch.mockResolvedValue(ok({}));
    await createSession({}, '');
    expect(lastCall().init.headers).not.toHaveProperty('Authorization');
  });

  it('returns the session owner so the page can say how files are handled', async () => {
    mockFetch.mockResolvedValue(ok({ id: 's1', user_id: 'oid-1' }));
    await expect(createSession({}, 'tok')).resolves.toEqual({ id: 's1', user_id: 'oid-1' });
  });
});

describe('errors', () => {
  it('turns a server error into an ApiError with the server message, status and code', async () => {
    mockFetch.mockResolvedValue(fail(413, { code: 'FILE_TOO_LARGE', message: 'Photos can be up to 50 MB' }));
    await expect(requestUpload('s1', { name: 'a', mime_type: 'image/jpeg', size_bytes: 1 })).rejects.toMatchObject({
      message: 'Photos can be up to 50 MB',
      status: 413,
      code: 'FILE_TOO_LARGE',
    });
  });

  it('uses a plain message when the server sends none', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 500, json: async () => { throw new Error('not json'); } });
    await expect(createSession({})).rejects.toMatchObject({ status: 500, message: 'Something went wrong. Please try again.' });
  });

  it('turns a lost connection into a friendly NETWORK error', async () => {
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const err = await createSession({}).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: 'NETWORK', message: 'No connection. Check your signal and try again.' });
  });
});

describe('upload identity calls', () => {
  it('createSession sends the name and verified proof in the body', async () => {
    mockFetch.mockResolvedValue(ok({ id: 's1', user_id: null }));
    await createSession({}, undefined, { name: 'Pat', verified_token: 'a.b' });
    expect(JSON.parse(lastCall().init.body as string)).toMatchObject({ name: 'Pat', verified_token: 'a.b' });
  });

  it('getVerifyOptions is a GET with no body', async () => {
    const { getVerifyOptions } = await import('../lib/api');
    mockFetch.mockResolvedValue(ok({ required: true, email: true, phone: false }));
    await getVerifyOptions();
    expect(lastCall().init.method).toBe('GET');
    expect(lastCall().init.body).toBeUndefined();
    expect(lastCall().url).toMatch(/\/verify\/options$/);
  });
});
