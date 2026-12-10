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

  const noWait = async () => {};
  it('turns a network failure into a friendly error', async () => {
    const f = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const err = await createApi('https://a', async () => 't', f, noWait).assets('').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('NETWORK');
    expect(f).toHaveBeenCalledTimes(3);
  });
  it('repeats a read after a busy 503 or a dropped call, then succeeds', async () => {
    const f = jest.fn().mockResolvedValueOnce(fail(503)).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(ok({ data: [], total: 0 }));
    await expect(createApi('https://a', async () => 't', f, noWait).assets('')).resolves.toEqual({ data: [], total: 0 });
    expect(f).toHaveBeenCalledTimes(3);
  });
  it('shows the status when a read keeps failing with 503', async () => {
    const f = jest.fn().mockResolvedValue(fail(503));
    await expect(createApi('https://a', async () => 't', f, noWait).assets('')).rejects.toMatchObject({ status: 503 });
    expect(f).toHaveBeenCalledTimes(3);
  });
  it('never repeats a write', async () => {
    const f = jest.fn().mockResolvedValue(fail(503));
    await expect(createApi('https://a', async () => 't', f, noWait).reject('i', 'n')).rejects.toMatchObject({ status: 503 });
    expect(f).toHaveBeenCalledTimes(1);
  });
  describe('Phase 2 services', () => {
    const run = async (call: (a: ReturnType<typeof createApi>) => Promise<unknown>) => {
      const f = jest.fn().mockResolvedValue(ok({}));
      await call(createApi('https://a', async () => 't', f));
      const [url, init] = f.mock.calls[0];
      return { url, init, body: init.body ? JSON.parse(init.body) : undefined };
    };

    it('creates post images', async () => {
      const r = await run((a) => a.autoVariants('a1'));
      expect(r.url).toBe('https://a/studio/v1/assets/a1/variants/auto');
      expect(r.init.method).toBe('POST');
    });
    it('saves a crop with PATCH', async () => {
      const r = await run((a) => a.cropVariant('v1', { crop_x: 1, crop_y: 2, crop_w: 3, crop_h: 4 }));
      expect(r.url).toBe('https://a/studio/v1/variants/v1');
      expect(r.init.method).toBe('PATCH');
      expect(r.body).toEqual({ crop_x: 1, crop_y: 2, crop_w: 3, crop_h: 4 });
    });
    it('posts as a dry run unless told otherwise', async () => {
      expect((await run((a) => a.postNow('c1'))).body).toEqual({ dry_run: true });
      expect((await run((a) => a.postNow('c1', false))).body).toEqual({ dry_run: false });
      expect((await run((a) => a.postNow('c1'))).url).toBe('https://a/campaigns/v1/campaigns/c1/post-now');
    });
    it('rejects with a reason', async () => {
      expect((await run((a) => a.rejectCampaign('c1', 'blurry'))).body).toEqual({ reason: 'blurry' });
    });
    it('adds an image to a campaign', async () => {
      const r = await run((a) => a.addCampaignAsset('c1', 'v9'));
      expect(r.url).toBe('https://a/campaigns/v1/campaigns/c1/assets');
      expect(r.body).toEqual({ asset_variant_id: 'v9' });
    });
    it('reads post history from the publisher', async () => {
      expect((await run((a) => a.posts('limit=50'))).url).toBe('https://a/publisher/v1/posts?limit=50');
      expect((await run((a) => a.post('p1'))).url).toBe('https://a/publisher/v1/posts/p1');
    });
    it('turns a 403 on approve into plain words', async () => {
      const f = jest.fn().mockResolvedValue(fail(403, { message: 'Insufficient role' }));
      await expect(createApi('https://a', async () => 't', f).approveCampaign('c1')).rejects.toMatchObject({ status: 403, message: expect.stringContaining('does not have access') });
    });
  });

  it('delete, restore and delete forever call the catalog service', async () => {
    const f = jest.fn().mockResolvedValue(ok({}));
    const api = createApi('https://a', async () => 't', f);
    await api.deleteAsset('a 1');
    await api.restoreAsset('a1');
    await api.purgeAsset('a1');
    expect(f.mock.calls.map((c) => [c[1].method, c[0]])).toEqual([
      ['DELETE', 'https://a/catalog/v1/assets/a%201'],
      ['POST', 'https://a/catalog/v1/assets/a1/restore'],
      ['POST', 'https://a/catalog/v1/assets/a1/purge'],
    ]);
    expect(JSON.parse(f.mock.calls[2][1].body)).toEqual({ confirm: 'DELETE' });
  });

  it('shows the API message when a photo is in a live campaign (409)', async () => {
    const f = jest.fn().mockResolvedValue(fail(409, { code: 'ASSET_IN_USE', message: 'in a campaign' }));
    await expect(createApi('https://a', async () => 't', f).deleteAsset('a1')).rejects.toMatchObject({ status: 409, message: 'in a campaign' });
  });

  it('shows the status for a 500 so it is not mistaken for a lost connection', async () => {
    const f = jest.fn().mockResolvedValue(fail(500, {}));
    await expect(createApi('https://a', async () => 't', f).measureFreshness()).rejects.toMatchObject({ status: 500, message: 'Something went wrong. Try again. (500)' });
  });

  it('updates, deletes and removes an image on a draft', async () => {
    const f = jest.fn().mockResolvedValue(ok({}));
    const api = createApi('https://a', async () => 't', f);
    await api.updateCampaign('c1', { name: 'N' });
    await api.deleteCampaign('c1');
    await api.removeCampaignAsset('c1', 'v 1');
    expect(f.mock.calls.map((c) => [c[0], c[1].method])).toEqual([
      ['https://a/campaigns/v1/campaigns/c1', 'PATCH'],
      ['https://a/campaigns/v1/campaigns/c1', 'DELETE'],
      ['https://a/campaigns/v1/campaigns/c1/assets/v%201', 'DELETE'],
    ]);
  });
});

describe('lifecycle calls', () => {
  it('calls revise, withdraw and history', async () => {
    const f = jest.fn().mockResolvedValue(ok({ data: [] }));
    const api = createApi('https://a', async () => 't', f);
    await api.reviseCampaign('c 1');
    await api.withdrawCampaign('c1');
    await api.campaignHistory('c1');
    expect(f.mock.calls.map((c) => [c[0], c[1].method])).toEqual([
      ['https://a/campaigns/v1/campaigns/c%201/revise', 'POST'],
      ['https://a/campaigns/v1/campaigns/c1/withdraw', 'POST'],
      ['https://a/campaigns/v1/campaigns/c1/history', 'GET'],
    ]);
  });
});
