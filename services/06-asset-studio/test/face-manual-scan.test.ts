// "Scan this photo": the request checks, resets and queues; the Lambda scans. Real (in-memory) database, fake Rekognition and SQS.
// Made-up photos only. No AWS call, no spend.
import sharp from 'sharp';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { requestManualScan } from '../src/face-scan-request';
import { handleScanMessages } from '../src/face-scan-lambda';
import { scanPhoto } from '../src/faces';
import { reserve } from '../src/face-spend';
import { createFacesRouter } from '../src/routes/faces';
import { newFaceTestDb, type FaceTestDb } from './helpers/face-db';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: 'u1', roles };
    next();
  },
}));
jest.setTimeout(60_000);

let db: FaceTestDb;
let image: Buffer;
let rekCalls: string[];
let sent: any[];
let nextRek: number;
let headMissing: boolean;
const q = (sql: string, p: unknown[] = []) => db.query(sql, p);

const rekognition = {
  send: async (cmd: any) => {
    const name = cmd.constructor.name;
    rekCalls.push(name);
    if (name === 'IndexFacesCommand') return { FaceRecords: [{ Face: { FaceId: `rek-${nextRek++}`, BoundingBox: { Left: 0.1, Top: 0.2, Width: 0.2, Height: 0.3 } } }] };
    if (name === 'SearchFacesCommand') return { FaceMatches: [] };
    return {};
  },
} as any;
const s3 = {
  send: async (cmd: any) => {
    const n = cmd.constructor.name;
    if (n === 'HeadObjectCommand' && headMissing) throw Object.assign(new Error('x'), { name: 'NotFound' });
    if (n === 'GetObjectCommand') return { Body: { transformToByteArray: async () => new Uint8Array(image) } };
    return {};
  },
} as any;
const sqs = { send: async (c: any) => void sent.push(c.input) };
const deps = () => ({ db, s3, rekognition, bucket: 'library', collection: 'faces-test', sqs });
const env: Record<string, string | undefined> = { FACE_SCAN_QUEUE_URL: 'https://sqs/q' };
const ask = (id: string, o = {}) => requestManualScan(deps() as any, id, o, env);
const photo = async (key = 'k') => {
  const id = randomUUID();
  await q('INSERT INTO media_assets (id, storage_key) VALUES ($1, $2)', [id, key]);
  return id;
};
const flag = (k: string, v: string) => q("INSERT INTO face_flags (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2", [k, v]);
const scanRow = async (id: string) => (await q('SELECT * FROM face_scans WHERE asset_id = $1', [id])).rows[0];

beforeAll(async () => {
  db = await newFaceTestDb();
  image = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#2a7' } }).jpeg().toBuffer();
});
afterAll(() => db.end());
beforeEach(async () => {
  await db.reset();
  rekCalls = [];
  sent = [];
  nextRek = 1;
  headMissing = false;
  delete process.env.FACE_MONTHLY_CAP_USD;
  delete env.FACE_MONTHLY_CAP_USD;
  delete process.env.FACE_SCAN_ENABLED;
  await flag('owner_decision', 'accept');
});

describe('requestManualScan', () => {
  it('queues one scan, calls nothing, and the queued message then scans through the live path', async () => {
    const id = await photo();
    expect(await ask(id)).toEqual({ ok: true, rescan: false });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ QueueUrl: 'https://sqs/q', MessageBody: JSON.stringify({ asset_id: id }) });
    expect(rekCalls).toEqual([]);
    expect(await scanRow(id)).toMatchObject({ status: 'queued', reason: 'manual' });
    expect((await handleScanMessages(deps() as any, { Records: [{ messageId: 'm', body: sent[0].MessageBody }] })).batchItemFailures).toEqual([]);
    expect(await scanRow(id)).toMatchObject({ status: 'scanned', face_count: 1 });
  });

  it('refuses with the reason: gate closed, scan off, no queue, no original, hidden duplicate, cap reached, not found', async () => {
    const id = await photo();
    await q("DELETE FROM face_flags WHERE key = 'owner_decision'");
    expect(await ask(id)).toMatchObject({ ok: false, code: 'GATE_CLOSED' });
    await flag('owner_decision', 'optout');
    expect(await ask(id)).toMatchObject({ ok: false, code: 'GATE_CLOSED' });
    await flag('owner_decision', 'accept');
    await flag('scan_enabled', 'false');
    expect(await ask(id)).toMatchObject({ ok: false, code: 'SCAN_OFF' });
    await flag('scan_enabled', 'true');
    expect(await requestManualScan(deps() as any, id, {}, {})).toMatchObject({ ok: false, code: 'NO_QUEUE' });
    expect(await ask(await photo(''))).toMatchObject({ ok: false, code: 'NO_ORIGINAL' });
    headMissing = true;
    expect(await ask(id)).toMatchObject({ ok: false, code: 'NO_ORIGINAL' });
    headMissing = false;
    await q("INSERT INTO asset_dup_links (asset_id, keeper_id, cluster_id, kind, state, reason) VALUES ($1, $2, $3, 'near', 'hidden', 'x')", [id, randomUUID(), randomUUID()]);
    expect(await ask(id)).toMatchObject({ ok: false, code: 'HIDDEN_DUPLICATE' });
    const other = await photo();
    env.FACE_MONTHLY_CAP_USD = '0.01';
    expect(await ask(other)).toMatchObject({ ok: false, code: 'CAP_REACHED' });
    expect(await ask(randomUUID())).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(sent).toEqual([]);
    expect(rekCalls).toEqual([]);
  });

  it('does not scan a photo that is scanning now, and a scanned photo needs "scan again"', async () => {
    const id = await photo();
    await ask(id);
    await scanPhoto(deps() as any, { id, storage_key: 'k' });
    expect(await ask(id)).toMatchObject({ ok: false, code: 'ALREADY_SCANNED' });
    await q("UPDATE face_scans SET status = 'scanning', claimed_at = NOW() WHERE asset_id = $1", [id]);
    expect(await ask(id, { rescan: true })).toMatchObject({ ok: false, code: 'IN_PROGRESS' });
  });

  it('scan again removes the old faces first, then queues; a named face is kept unless staff confirm', async () => {
    const id = await photo();
    await scanPhoto(deps() as any, { id, storage_key: 'k' });
    const face = (await q('SELECT face_id FROM face_detections WHERE asset_id = $1', [id])).rows[0].face_id;
    await q("INSERT INTO face_group_person (face_id, person_id, linked_by) VALUES ($1, $2, 'u1')", [face, randomUUID()]);
    const r = await ask(id, { rescan: true });
    expect(r).toMatchObject({ ok: false, code: 'HAS_NAMED', named: 1 });
    expect((await q('SELECT 1 FROM face_detections WHERE asset_id = $1', [id])).rows).toHaveLength(1);
    expect(sent).toHaveLength(0);
    expect(await ask(id, { rescan: true, confirmNamed: true })).toEqual({ ok: true, rescan: true });
    expect((await q('SELECT 1 FROM face_detections WHERE asset_id = $1', [id])).rows).toHaveLength(0);
    expect(await scanRow(id)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(sent).toHaveLength(1);
  });

  it('a queue that is down says so and leaves the photo queued for the sweep', async () => {
    const id = await photo();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const r = await requestManualScan({ ...deps(), sqs: { send: async () => { throw new Error('down'); } } } as any, id, {}, env);
    expect(r).toMatchObject({ ok: false, code: 'QUEUE_DOWN' });
    expect(await scanRow(id)).toMatchObject({ status: 'queued' });
  });

  it('the monthly cap still holds inside the scan: nothing is called and the photo is paused', async () => {
    const id = await photo();
    await ask(id);
    process.env.FACE_MONTHLY_CAP_USD = '0.01';
    expect(await reserve(db as any, id, 0, 0)).toBe(true);
    await scanPhoto(deps() as any, { id, storage_key: 'k' });
    expect(rekCalls).toEqual([]);
    expect(await scanRow(id)).toMatchObject({ status: 'budget_paused', reason: 'monthly_cap' });
  });
});

describe('POST /assets/:id/faces/scan', () => {
  const app = () => {
    process.env.FACE_SCAN_QUEUE_URL = 'https://sqs/q';
    const a = express();
    a.use(express.json());
    a.use(createFacesRouter({ ...deps(), sign: async () => 'u', auth: { tenantId: 't', clientId: 'c' } } as any));
    return a;
  };
  afterEach(() => delete process.env.FACE_SCAN_QUEUE_URL);

  it('answers the preflight 204 with no sign-in', async () => {
    const id = await photo();
    const res = await request(app()).options(`/assets/${id}/faces/scan`).set('Origin', 'https://x').set('Access-Control-Request-Method', 'POST');
    expect(res.status).toBe(204);
  });

  it('is staff only, queues with 202, and maps a refusal to 409 with its code', async () => {
    const id = await photo();
    expect((await request(app()).post(`/assets/${id}/faces/scan`)).status).toBe(403);
    expect((await request(app()).post(`/assets/${id}/faces/scan`).set({ 'x-test-roles': 'volunteer' })).status).toBe(403);
    const ok = await request(app()).post(`/assets/${id}/faces/scan`).set({ 'x-test-roles': 'marketing_manager' });
    expect(ok.status).toBe(202);
    expect(ok.body.data).toEqual({ status: 'queued', rescan: false });
    const again = await request(app()).post(`/assets/${id}/faces/scan`).set({ 'x-test-roles': 'marketing_manager' }).send({});
    expect(again.status).toBe(202); // still queued, not scanned: asking again is harmless
    await flag('owner_decision', 'optout');
    const closed = await request(app()).post(`/assets/${id}/faces/scan`).set({ 'x-test-roles': 'marketing_manager' });
    expect(closed.status).toBe(409);
    expect(closed.body.code).toBe('GATE_CLOSED');
    expect((await request(app()).post('/assets/nope/faces/scan').set({ 'x-test-roles': 'marketing_manager' })).status).toBe(404);
  });

  it('GET shows the scan status', async () => {
    const id = await photo();
    await ask(id);
    const res = await request(app()).get(`/assets/${id}/faces`).set({ 'x-test-roles': 'marketing_manager' });
    expect(res.body).toMatchObject({ data: [], scanned: true, scan_status: 'queued', scan_reason: 'manual' });
  });
});
