import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';
process.env.AWS_EVENTBRIDGE_BUS = 'frys-events';

const mockQuery = jest.fn();
const mockEbSend = jest.fn();
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: class { send = (...a: unknown[]) => mockEbSend(...a); },
  PutEventsCommand: class { constructor(public input: unknown) {} },
}));
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: () => (req: any, _res: any, next: any) => {
    req.user = { oid: 'a1b2c3d4-0000-4000-8000-00000000aaaa', roles: ['marketing_manager'] };
    next();
  },
}));

import { consentRouter } from '../src/routes/consent';
import { playersRouter } from '../src/routes/players';

const app = express();
app.use(express.json());
app.use('/consent', consentRouter);
app.use('/players', playersRouter);

const PLAYER = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const RECORD = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const events = () => mockEbSend.mock.calls.map((c) => (c[0] as any).input.Entries[0]);
const sqlOf = (n: number) => String(mockQuery.mock.calls[n][0]);
const paramsOf = (n: number) => mockQuery.mock.calls[n][1] as unknown[];

beforeEach(() => {
  jest.resetAllMocks();
  mockEbSend.mockResolvedValue({});
  mockQuery.mockImplementation(async (sql: string, params: unknown[]) => {
    if (sql.includes('INSERT INTO consent_records')) return { rows: [{ id: RECORD, player_id: PLAYER, allowed_uses: JSON.parse(params[7] as string) }] };
    if (sql.includes('SELECT * FROM consent_records')) return { rows: [{ id: RECORD, player_id: PLAYER, granted: true, allowed_uses: ['website'] }] };
    if (sql.includes('UPDATE consent_records')) return { rows: [{ id: RECORD, player_id: PLAYER, granted: true }] };
    if (sql.includes('UPDATE players')) return { rows: [{ id: PLAYER }] };
    if (sql.includes('INSERT INTO consent_audit_log')) return { rows: [] };
    throw new Error('unexpected SQL: ' + sql);
  });
});

const create = (extra: object = {}) => request(app).post('/consent').send({ player_id: PLAYER, form_version: 'v1', granted: true, ...extra });

describe('POST /consent: allowed_uses is a checked list stored as JSON', () => {
  it('stores the list as JSON text, not as a JavaScript array', async () => {
    const res = await create({ allowed_uses: ['website', 'print'] });
    expect(res.status).toBe(201);
    expect(paramsOf(0)[7]).toBe('["website","print"]');
  });

  it('defaults to an empty list when none is given', async () => {
    await create();
    expect(paramsOf(0)[7]).toBe('[]');
  });

  it('puts the cleaned list in the event, not the raw input', async () => {
    await create({ allowed_uses: [' website ', 'website', 'print'] });
    expect(paramsOf(0)[7]).toBe('["website","print"]');
    expect(JSON.parse(events()[0].Detail).uses).toEqual(['website', 'print']);
  });

  it.each([
    ['a string', 'website'],
    ['an object', { a: 1 }],
    ['a number in the list', ['website', 7]],
    ['an empty item', ['']],
    ['too many items', Array.from({ length: 21 }, (_, i) => `u${i}`)],
    ['a very long item', ['x'.repeat(51)]],
  ])('rejects %s with 400, and writes nothing', async (_label, allowed_uses) => {
    const res = await create({ allowed_uses });
    expect(res.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
    expect(mockEbSend).not.toHaveBeenCalled();
  });

  it('still requires the basic fields', async () => {
    expect((await request(app).post('/consent').send({ allowed_uses: ['website'] })).status).toBe(400);
  });
});

describe('PATCH /consent/:id', () => {
  const patch = (body: object) => request(app).patch(`/consent/${RECORD}`).send(body);

  it('leaves allowed_uses alone when the field is not sent (passes null to COALESCE)', async () => {
    await patch({ granted: false });
    const updateCall = mockQuery.mock.calls.findIndex((c) => String(c[0]).includes('UPDATE consent_records'));
    expect(paramsOf(updateCall)[2]).toBeNull();
  });

  it('leaves allowed_uses alone when it is null', async () => {
    await patch({ allowed_uses: null });
    const updateCall = mockQuery.mock.calls.findIndex((c) => String(c[0]).includes('UPDATE consent_records'));
    expect(paramsOf(updateCall)[2]).toBeNull();
  });

  it('replaces allowed_uses with the checked list as JSON text', async () => {
    const res = await patch({ allowed_uses: ['social'] });
    expect(res.status).toBe(200);
    const updateCall = mockQuery.mock.calls.findIndex((c) => String(c[0]).includes('UPDATE consent_records'));
    expect(paramsOf(updateCall)[2]).toBe('["social"]');
  });

  it('can set an empty list on purpose (revoke every use)', async () => {
    await patch({ allowed_uses: [] });
    const updateCall = mockQuery.mock.calls.findIndex((c) => String(c[0]).includes('UPDATE consent_records'));
    expect(paramsOf(updateCall)[2]).toBe('[]');
  });

  it('rejects a bad list with 400 before reading or writing anything', async () => {
    const res = await patch({ allowed_uses: 'website' });
    expect(res.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('sets updated_at itself (there is no trigger)', async () => {
    await patch({ granted: false });
    const updateCall = mockQuery.mock.calls.findIndex((c) => String(c[0]).includes('UPDATE consent_records'));
    expect(sqlOf(updateCall)).toMatch(/updated_at = NOW\(\)/);
  });
});

describe('PATCH /players/:id', () => {
  it('sets updated_at itself (there is no trigger)', async () => {
    await request(app).patch(`/players/${PLAYER}`).send({ first_name: 'Sam' });
    expect(sqlOf(0)).toMatch(/updated_at = NOW\(\)/);
    expect(paramsOf(0)).toEqual(['Sam', PLAYER]);
  });

  it('sends metadata as an object (the driver turns it into JSON)', async () => {
    await request(app).patch(`/players/${PLAYER}`).send({ metadata: { jersey: 9 } });
    expect(paramsOf(0)[0]).toEqual({ jersey: 9 });
  });
});
