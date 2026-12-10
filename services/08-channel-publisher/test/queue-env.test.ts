// The queue address env name must match what terraform sets (REEL_POLL_QUEUE_URL). A mismatch refused every real Reel.
const URL_VALUE = 'https://sqs.test/123/reel-poll';
const sqsQueue = jest.fn((url: string) => ({ send: jest.fn(), url }));

jest.mock('@frys/db', () => ({ createDb: () => ({ query: jest.fn(), end: jest.fn() }) }));
jest.mock('@frys/lambda-http', () => ({ loadSecrets: async () => undefined }));
jest.mock('../src/aws.js', () => ({ sqsQueue, lambdaInvoker: jest.fn(), s3TrackStore: jest.fn() }));
const appOpts: any[] = [];
jest.mock('../src/app.js', () => ({ createApp: (o: unknown) => { appOpts.push(o); return {}; } }));
const pollDeps: any[] = [];
jest.mock('../src/reel-poller.js', () => ({ handleReelPoll: async (d: unknown) => { pollDeps.push(d); } }));

beforeEach(() => { jest.resetModules(); sqsQueue.mockClear(); appOpts.length = 0; pollDeps.length = 0; });

test('publisher builds a queue from REEL_POLL_QUEUE_URL', () => {
  process.env.REEL_POLL_QUEUE_URL = URL_VALUE;
  require('../src/main-app');
  expect(sqsQueue).toHaveBeenCalledWith(URL_VALUE);
  expect(appOpts[0].queue).toBeDefined();
});

test('publisher has no queue when REEL_POLL_QUEUE_URL is unset (the old name is ignored)', () => {
  delete process.env.REEL_POLL_QUEUE_URL;
  process.env.REEL_QUEUE_URL = URL_VALUE;
  require('../src/main-app');
  expect(appOpts[0].queue).toBeUndefined();
  delete process.env.REEL_QUEUE_URL;
});

test('poller reads the same name', async () => {
  process.env.REEL_POLL_QUEUE_URL = URL_VALUE;
  const { handler } = require('../src/reel-poller-lambda');
  await handler({ Records: [] });
  expect(sqsQueue).toHaveBeenCalledWith(URL_VALUE);
});
