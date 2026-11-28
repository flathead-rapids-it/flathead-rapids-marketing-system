import express from 'express';
import request from 'supertest';
import { optionalCors } from '../src/cors';

function appWith(setting: string | undefined) {
  const app = express();
  app.use(optionalCors(setting));
  app.post('/uploads', (_req, res) => res.json({ ok: true }));
  return app;
}

const ORIGIN = 'http://localhost:3000';

describe('optionalCors', () => {
  it('does nothing when unset (as in AWS, where API Gateway handles it)', async () => {
    const res = await request(appWith(undefined)).post('/uploads').set('Origin', ORIGIN);
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it.each(['', '  ', ',', ' , '])('does nothing when set to %p', async (value) => {
    const res = await request(appWith(value)).post('/uploads').set('Origin', ORIGIN);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('allows a listed origin, echoing that exact origin', async () => {
    const res = await request(appWith(ORIGIN)).post('/uploads').set('Origin', ORIGIN);
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(res.headers.vary).toMatch(/Origin/);
  });

  it('never answers with a wildcard', async () => {
    const res = await request(appWith('*')).post('/uploads').set('Origin', 'http://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('does not allow an origin that is not listed', async () => {
    const res = await request(appWith(ORIGIN)).post('/uploads').set('Origin', 'http://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('is exact: a different port or scheme does not match', async () => {
    for (const origin of ['http://localhost:3001', 'https://localhost:3000', 'http://localhost:3000.evil.example']) {
      const res = await request(appWith(ORIGIN)).post('/uploads').set('Origin', origin);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it('accepts several origins, with spaces around the commas', async () => {
    const app = appWith(` ${ORIGIN} , https://upload.example.org `);
    expect((await request(app).post('/uploads').set('Origin', 'https://upload.example.org')).headers['access-control-allow-origin']).toBe('https://upload.example.org');
    expect((await request(app).post('/uploads').set('Origin', ORIGIN)).headers['access-control-allow-origin']).toBe(ORIGIN);
  });

  it('answers a preflight request with 204 and the allowed headers (needed for the Authorization header)', async () => {
    const res = await request(appWith(ORIGIN))
      .options('/uploads')
      .set('Origin', ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization,content-type');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-headers']).toMatch(/authorization/);
    expect(res.headers['access-control-allow-methods']).toMatch(/POST/);
  });

  it('gives a preflight from an unlisted origin no permission headers', async () => {
    const res = await request(appWith(ORIGIN)).options('/uploads').set('Origin', 'http://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
