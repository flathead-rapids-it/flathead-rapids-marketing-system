import { createLinkHook } from '../src/link-published';

const post = (o: object = {}) => ({ id: 'p1', status: 'published', channel_post_id: 'm1', ...o });

test('published post: tells Analytics with its id', async () => {
  const invoke = jest.fn(async () => undefined);
  await createLinkHook({ invoke })(post());
  expect(invoke).toHaveBeenCalledWith({ action: 'link_published', post_id: 'p1' });
});

test('failed, pending or id-less posts are not sent', async () => {
  const invoke = jest.fn(async () => undefined);
  const hook = createLinkHook({ invoke });
  await hook(post({ status: 'failed' }));
  await hook(post({ channel_post_id: null }));
  await hook(null);
  expect(invoke).not.toHaveBeenCalled();
});

test('an error from Analytics never reaches the caller', async () => {
  const invoke = jest.fn(async () => { throw new Error('AccessDenied'); });
  await expect(createLinkHook({ invoke })(post())).resolves.toBeUndefined();
});

test('a slow answer is given up after the wait', async () => {
  const invoke = jest.fn(() => new Promise<void>(() => undefined));
  const t0 = Date.now();
  await createLinkHook({ invoke }, 30)(post());
  expect(Date.now() - t0).toBeLessThan(1000);
});

test('no function name set: does nothing', async () => {
  await expect(createLinkHook(undefined)(post())).resolves.toBeUndefined();
});
