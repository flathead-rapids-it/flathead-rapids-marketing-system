import { ApiError, createApi } from '../lib/api';

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const fail = (status: number, body: unknown = {}) => ({ ok: false, status, json: async () => body }) as Response;

describe('createApi', () => {
  it('sends the token and calls the right service path', async () => {
    const f = jest.fn().mockResolvedValue(ok({ data: [], total: 0 }));
    const api = createApi('https://api.example.org/', async () => 'tok', f);
    await api.moderationQueue();
    expect(f).toHaveBeenCalledWith('https://api.example.org/guard/v1/moderation/queue', {
      method: 'GET',
      headers: { Authorization: 'Bearer tok' },
      body: undefined,
    });
  });

  it('rejects with a note in the body', async () => {
    const f = jest.fn().mockResolvedValue(ok({}));
    await createApi('https://a', async () => 't', f).reject('id 1', 'blurry');
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://a/guard/v1/moderation/queue/id%201/reject');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ note: 'blurry' });
  });

  it('passes the library query through', async () => {
    const f = jest.fn().mockResolvedValue(ok({ data: [], total: 0 }));
    await createApi('https://a', async () => 't', f).assets('media_type=photo&limit=48');
    expect(f.mock.calls[0][0]).toBe('https://a/catalog/v1/assets?media_type=photo&limit=48');
  });

  it('does not call the API when signed out', async () => {
    const f = jest.fn();
    await expect(createApi('https://a', async () => undefined, f).moderationQueue()).rejects.toMatchObject({ status: 401 });
    expect(f).not.toHaveBeenCalled();
  });

  it('explains a 403 in plain words', async () => {
    const f = jest.fn().mockResolvedValue(fail(403, { message: 'Insufficient role' }));
    await expect(createApi('https://a', async () => 't', f).assets('')).rejects.toThrow('does not have access');
  });

  it('turns a network failure into a friendly error', async () => {
    const f = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const err = await createApi('https://a', async () => 't', f).assets('').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('NETWORK');
  });
});
