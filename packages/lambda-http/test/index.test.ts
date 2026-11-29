import express from 'express';
import { createApiHandler, loadSecrets, unwrapApp } from '../src/index';

// A minimal API Gateway HTTP API (payload 2.0) event.
function event(method: string, path: string, body?: unknown) {
  return {
    version: '2.0',
    routeKey: `ANY /ingest/v1/{proxy+}`,
    rawPath: path,
    rawQueryString: '',
    headers: { 'content-type': 'application/json' },
    requestContext: { http: { method, path, sourceIp: '1.2.3.4' }, stage: '$default' },
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
  };
}

describe('loadSecrets', () => {
  it('reads each secret into the env', async () => {
    const env: NodeJS.ProcessEnv = { SECRET_ARNS: JSON.stringify({ A: 'arn:a', B: 'arn:b' }) };
    await loadSecrets(env, async (arn) => `value-of-${arn}`);
    expect(env.A).toBe('value-of-arn:a');
    expect(env.B).toBe('value-of-arn:b');
  });

  it('keeps a value already set (local runs)', async () => {
    const env: NodeJS.ProcessEnv = { SECRET_ARNS: JSON.stringify({ A: 'arn:a' }), A: 'local' };
    const read = jest.fn();
    await loadSecrets(env, read);
    expect(env.A).toBe('local');
    expect(read).not.toHaveBeenCalled();
  });

  it('does nothing without SECRET_ARNS', async () => {
    const read = jest.fn();
    await loadSecrets({}, read);
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects bad JSON', async () => {
    await expect(loadSecrets({ SECRET_ARNS: '{nope' }, jest.fn())).rejects.toThrow(/SECRET_ARNS/);
  });
});

describe('unwrapApp', () => {
  const app = express();
  it.each([
    ['the app', app],
    ['a module', { default: app }],
    ['a CommonJS module', { default: { default: app } }],
  ])('finds the app in %s', (_label, loaded) => expect(unwrapApp(loaded)).toBe(app));

  it('rejects something else', () => expect(() => unwrapApp({ default: 1 })).toThrow(/Express/));
});

describe('createApiHandler', () => {
  const app = express();
  app.use(express.json());
  app.get('/health', (_req, res) => res.json({ ok: true, secret: process.env.TEST_SECRET ?? null }));
  app.post('/uploads', (req, res) => res.status(201).json({ got: req.body }));

  beforeEach(() => {
    process.env.SECRET_ARNS = JSON.stringify({ TEST_SECRET: 'arn:test' });
    delete process.env.TEST_SECRET;
  });

  it('strips the base path and routes to the app', async () => {
    const handler = createApiHandler(async () => app, '/ingest/v1', async () => 's3cret');
    const res: any = await handler(event('GET', '/ingest/v1/health'), {});
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true, secret: 's3cret' });
  });

  it('passes the JSON body through', async () => {
    const handler = createApiHandler(async () => app, '/ingest/v1', async () => 'x');
    const res: any = await handler(event('POST', '/ingest/v1/uploads', { a: 1 }), {});
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body)).toEqual({ got: { a: 1 } });
  });

  it('loads secrets before the app, and only once', async () => {
    const order: string[] = [];
    const read = jest.fn(async () => {
      order.push('secret');
      return 'x';
    });
    const handler = createApiHandler(async () => {
      order.push('app');
      return app;
    }, '/ingest/v1', read);
    await handler(event('GET', '/ingest/v1/health'), {});
    await handler(event('GET', '/ingest/v1/health'), {});
    expect(order).toEqual(['secret', 'app']);
  });

  it('retries a failed start on the next request', async () => {
    let calls = 0;
    const handler = createApiHandler(async () => {
      calls += 1;
      if (calls === 1) throw new Error('boom');
      return app;
    }, '/ingest/v1', async () => 'x');
    await expect(handler(event('GET', '/ingest/v1/health'), {})).rejects.toThrow('boom');
    const res: any = await handler(event('GET', '/ingest/v1/health'), {});
    expect(res.statusCode).toBe(200);
  });
});
