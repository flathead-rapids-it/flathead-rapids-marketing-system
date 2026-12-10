import { verifyServiceToken } from '@frys/auth-middleware';
import { createSettleHook } from '../src/reel-settle';

const KEY = 'k'.repeat(48);
const OBJ = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';
const OID = '33333333-3333-4333-8333-333333333333';
const env = { PLANNER_API_URL: 'https://api.test/campaigns/v1/', SCHEDULER_SERVICE_KEY: KEY };
const post = (o: object = {}) => ({ id: 'p1', campaign_id: OBJ, post_id: ITEM, channel: 'instagram', attempted_by: OID, status: 'published', channel_post_id: 'm1', permalink: 'https://ig.test/r/1', error: null, ...o });
const okFetch = () => jest.fn(async (_u: any, _i?: any) => ({ status: 200 }) as any);

test('published: posts state done with permalink and a token the Planner accepts', async () => {
  const f = okFetch();
  await createSettleHook(env, f as any)(post());
  const [url, init] = f.mock.calls[0];
  expect(url).toBe(`https://api.test/campaigns/v1/internal/items/${OBJ}/instagram/settle`);
  expect(JSON.parse(init.body)).toEqual({ item_id: ITEM, state: 'done', result: { channel_post_id: 'm1', permalink: 'https://ig.test/r/1' } });
  const u = verifyServiceToken(init.headers.authorization.replace('Bearer ', ''), [KEY]);
  expect(u?.campaignId).toBe(OBJ);
  expect(u?.oid).toBe(OID);
});

test('failed: posts state failed with the error text', async () => {
  const f = okFetch();
  await createSettleHook(env, f as any)(post({ status: 'failed', error: 'Instagram could not process the Reel' }));
  const body = JSON.parse(f.mock.calls[0][1].body);
  expect(body.state).toBe('failed');
  expect(body.result.message).toContain('could not process');
});

test('Planner unreachable or slow: the hook resolves and does not throw', async () => {
  const f = jest.fn(async () => { throw new Error('network down'); });
  await expect(createSettleHook(env, f as any)(post())).resolves.toBeUndefined();
});

test('env missing: no call, no throw', async () => {
  const f = okFetch();
  await createSettleHook({}, f as any)(post());
  await createSettleHook({ PLANNER_API_URL: env.PLANNER_API_URL }, f as any)(post());
  expect(f).not.toHaveBeenCalled();
});

test('legacy campaign post (post_id = campaign_id) and dry runs make no call; a repeat call is harmless', async () => {
  const f = okFetch();
  const hook = createSettleHook(env, f as any);
  await hook(post({ post_id: OBJ }));
  await hook(post({ status: 'dry_run' }));
  expect(f).not.toHaveBeenCalled();
  await hook(post());
  await hook(post());
  expect(f).toHaveBeenCalledTimes(2); // the Planner only changes a 'firing' or 'unknown' row, so the second is a no-op there
});
