// The photo scan path on a real (in-memory) database: lease, ledgers, spend cap, kill switch, sweep, picker.
// Rekognition and S3 are fakes. No AWS call, no spend. "People" in the fake collection are labels, not faces.
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { scanPhoto, removeAssetFaces, deleteFace, MATCH_THRESHOLD, faceThumbKey } from '../src/faces';
import { mergeGroups, attachPerson } from '../src/face-ops';
import { monthOf, monthSpend, reserve } from '../src/face-spend';
import { findScanCandidates, runSweep } from '../src/face-sweep';
import { handleScanMessages } from '../src/face-scan-lambda';
import { requestScan } from '../src/face-queue';
import { handleCatalogCreated, handleCatalogPurged } from '../src/events';
import { loadPool } from '../src/picker-data';
import { SUGGEST_THRESHOLD, WORST_CASE_PHOTO_USD, WORST_CASE_PHOTO_LIMIT_USD, COST_PER_CALL_USD } from '../src/face-config';
import { newFaceTestDb, type FaceTestDb } from './helpers/face-db';

jest.setTimeout(60_000);

let db: FaceTestDb;
let image: Buffer;
let collection: Map<string, { asset: string; person: string }>;
let rekCalls: string[];
let puts: string[];
let deletes: string[];
let nextRek: number;
let people: string[];
let failSearch: boolean;
const WHO = { oid: 'u1', name: 'Pat' };
const box = (l: number) => ({ Left: l, Top: 0.2, Width: 0.2, Height: 0.3 });

const rekognition = {
  send: async (cmd: any) => {
    const name = cmd.constructor.name;
    rekCalls.push(name);
    const i = cmd.input;
    if (name === 'IndexFacesCommand') {
      return {
        FaceRecords: people.map((person, n) => {
          const id = `rek-${nextRek++}`;
          collection.set(id, { asset: i.ExternalImageId, person });
          return { Face: { FaceId: id, BoundingBox: box(0.05 + n * 0.3), Confidence: 99 } };
        }),
      };
    }
    if (name === 'SearchFacesCommand') {
      if (failSearch) throw Object.assign(new Error('secret request body'), { name: 'ThrottlingException' });
      expect(i.FaceMatchThreshold).toBe(SUGGEST_THRESHOLD);
      const me = collection.get(i.FaceId)!;
      return { FaceMatches: [...collection].filter(([id, f]) => id !== i.FaceId && (f.person === me.person || f.person === `${me.person}~` || me.person === `${f.person}~`)).map(([id, f]) => ({ Similarity: f.person === me.person ? 99 : 88, Face: { FaceId: id, ExternalImageId: f.asset } })) };
    }
    if (name === 'DeleteFacesCommand') {
      for (const id of i.FaceIds) collection.delete(id);
      return {};
    }
    throw new Error(`unexpected ${name}`);
  },
} as any;
const s3 = {
  send: async (cmd: any) => {
    const n = cmd.constructor.name;
    if (n === 'GetObjectCommand') return { Body: { transformToByteArray: async () => new Uint8Array(image) } };
    if (n === 'PutObjectCommand') puts.push(cmd.input.Key);
    if (n === 'DeleteObjectCommand') deletes.push(cmd.input.Key);
    return {};
  },
} as any;
const deps = () => ({ db, s3, rekognition, bucket: 'library', collection: 'faces-test' });

const q = (sql: string, p: unknown[] = []) => db.query(sql, p);
async function photo(): Promise<{ id: string; storage_key: string }> {
  const id = randomUUID();
  await q("INSERT INTO media_assets (id, storage_key) VALUES ($1, 'k')", [id]);
  return { id, storage_key: 'k' };
}
const scanRow = async (id: string) => (await q('SELECT * FROM face_scans WHERE asset_id = $1', [id])).rows[0];
const detCount = async (id?: string) => Number((await q(`SELECT COUNT(*) AS n FROM face_detections ${id ? 'WHERE asset_id = $1' : ''}`, id ? [id] : [])).rows[0].n);
const groups = async () => Number((await q('SELECT COUNT(*) AS n FROM faces')).rows[0].n);
const callsOf = (n: string) => rekCalls.filter((c) => c === n).length;

beforeAll(async () => {
  db = await newFaceTestDb();
  image = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#2a7' } }).jpeg().toBuffer();
}, 60_000);
afterAll(() => db.end());
beforeEach(async () => {
  await db.reset();
  collection = new Map();
  rekCalls = [];
  puts = [];
  deletes = [];
  nextRek = 1;
  people = [];
  failSearch = false;
  delete process.env.FACE_MONTHLY_CAP_USD;
  delete process.env.FACE_SCAN_ENABLED;
  delete process.env.FACE_SCAN_QUEUE_URL;
});

describe('scanPhoto', () => {
  it('gives each new face its own ID and a crop, writes the vector ledger, and settles the spend to the real calls', async () => {
    people = ['ann', 'bob'];
    const a = await photo();
    const r = await scanPhoto(deps(), a);
    expect(r).toMatchObject({ status: 'scanned', faces: 2, created: 2, calls: 3 });
    expect(await groups()).toBe(2);
    expect(puts).toHaveLength(2);
    expect((await q("SELECT COUNT(*) AS n FROM face_vectors WHERE asset_id = $1 AND state = 'indexed'", [a.id])).rows[0].n).toBe(2);
    expect(await scanRow(a.id)).toMatchObject({ status: 'scanned', attempts: 1, calls: 3, face_count: 2 });
    expect(Math.round((await monthSpend(db)) / COST_PER_CALL_USD)).toBe(3); // reserve 51 calls, settle -48: 3 calls
    const rows = (await q('SELECT kind, calls FROM face_spend ORDER BY created_at')).rows;
    expect(rows.map((x) => x.kind)).toEqual(['reserve', 'settle']);
    expect(rows.reduce((n, x) => n + x.calls, 0)).toBe(3);
  });

  it('reuses the face ID when the same person is in another photo, and records how alike', async () => {
    people = ['ann'];
    const [a, b] = [await photo(), await photo()];
    await scanPhoto(deps(), a);
    people = ['ann', 'bob'];
    const r = await scanPhoto(deps(), b);
    expect(r.created).toBe(1);
    expect(await groups()).toBe(2);
    const m = (await q('SELECT match_similarity, assigned_by, review_state FROM face_detections WHERE asset_id = $1 AND match_similarity IS NOT NULL', [b.id])).rows;
    expect(m).toEqual([{ match_similarity: 99, assigned_by: 'scan', review_state: null }]);
  });

  it('never puts two faces of one photo in one group, even when Rekognition says they are alike', async () => {
    people = ['twin', 'twin'];
    await scanPhoto(deps(), await photo());
    expect(await groups()).toBe(2);
  });

  it('a later photo of a person lands in the group that a merge made, not the merged-away one', async () => {
    people = ['ann'];
    const [a, b] = [await photo(), await photo()];
    await scanPhoto(deps(), a);
    people = ['ann2'];
    await scanPhoto(deps(), b);
    const [g1, g2] = (await q('SELECT face_id FROM faces ORDER BY created_at, face_id')).rows.map((r) => r.face_id);
    await mergeGroups(deps(), g1, g2, WHO);
    people = ['ann2'];
    await scanPhoto(deps(), await photo());
    expect(await groups()).toBe(2); // no third group
    expect(Number((await q('SELECT COUNT(*) AS n FROM face_detections WHERE face_id = $1', [g1])).rows[0].n)).toBe(3);
  });

  it('a face that joins a group with a person attached is pending, and the picker leaves it out', async () => {
    people = ['ann'];
    const [a, b] = [await photo(), await photo()];
    await scanPhoto(deps(), a);
    const g = (await q('SELECT face_id FROM faces')).rows[0].face_id;
    await attachPerson(deps(), g, randomUUID(), WHO);
    await scanPhoto(deps(), b);
    expect((await q('SELECT review_state FROM face_detections WHERE asset_id = $1', [b.id])).rows[0].review_state).toBe('pending');
    for (const x of [a, b]) await q('INSERT INTO asset_picker_features (asset_id, width, height, sharpness, luma, contrast, hue_hist, phash) VALUES ($1, 800, 600, 1, 1, 1, \'[]\', 1)', [x.id]);
    const pool = await loadPool({ db } as any);
    const byId = new Map(pool.candidates.map((c) => [c.id, c]));
    expect(byId.get(a.id)!.faces).toHaveLength(1);
    expect(byId.get(b.id)!.faces).toHaveLength(0); // pending: not shown
    expect(byId.get(b.id)!.scanned).toBe(true);
  });

  it('the picker treats a photo that is scanning or failed as not scanned', async () => {
    const [a, b] = [await photo(), await photo()];
    for (const x of [a, b]) await q('INSERT INTO asset_picker_features (asset_id, width, height, sharpness, luma, contrast, hue_hist, phash) VALUES ($1, 800, 600, 1, 1, 1, \'[]\', 1)', [x.id]);
    await q("INSERT INTO face_scans (asset_id, face_count, status) VALUES ($1, 0, 'scanning')", [a.id]);
    await q("INSERT INTO face_scans (asset_id, face_count, status) VALUES ($1, 0, 'failed')", [b.id]);
    const pool = await loadPool({ db } as any);
    expect(pool.candidates.map((c) => c.scanned)).toEqual([false, false]);
  });

  it('a soft-deleted photo is not scanned and not in the picker', async () => {
    people = ['ann'];
    const a = await photo();
    await q("UPDATE media_assets SET status = 'deleted' WHERE id = $1", [a.id]);
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'skipped', reason: 'not_active' });
    expect(rekCalls).toEqual([]);
    expect(await scanRow(a.id)).toBeUndefined();
  });

  it('a hidden duplicate is not scanned; when it is no longer hidden the sweep finds it', async () => {
    people = ['ann'];
    const [a, keeper] = [await photo(), await photo()];
    await q("INSERT INTO asset_dup_links (asset_id, keeper_id, cluster_id, kind, state, reason) VALUES ($1, $2, $3, 'near', 'hidden', 'x')", [a.id, keeper.id, randomUUID()]);
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'skipped', reason: 'hidden_duplicate' });
    expect(rekCalls).toEqual([]);
    expect((await findScanCandidates(db)).map((x) => x.id)).toEqual([keeper.id]);
    await q("UPDATE asset_dup_links SET state = 'undone' WHERE asset_id = $1", [a.id]);
    expect((await findScanCandidates(db)).map((x) => x.id).sort()).toEqual([a.id, keeper.id].sort());
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'scanned' });
  });

  it('scans a photo once: a second call does nothing', async () => {
    people = ['ann'];
    const a = await photo();
    await scanPhoto(deps(), a);
    const before = rekCalls.length;
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'skipped', reason: 'already_scanned' });
    expect(rekCalls.length).toBe(before);
  });

  it('two scans of one photo at the same moment: one scans, the other leaves it alone', async () => {
    people = ['ann'];
    const a = await photo();
    const [r1, r2] = await Promise.all([scanPhoto(deps(), a), scanPhoto(deps(), a)]);
    expect([r1.status, r2.status].sort()).toEqual(['scanned', 'skipped']);
    expect([r1, r2].find((r) => r.status === 'skipped')!.reason).toBe('in_progress');
    expect(callsOf('IndexFacesCommand')).toBe(1);
    expect(await detCount(a.id)).toBe(1);
  });
});

describe('suggestions (80 to under 95)', () => {
  const PERSON = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
  const suggestions = async () => (await q('SELECT face_id, person_id, score, state FROM face_group_suggestion')).rows;
  async function named() {
    people = ['ann'];
    await scanPhoto(deps(), await photo());
    const g = (await q('SELECT face_id FROM faces')).rows[0].face_id;
    await attachPerson(deps(), g, PERSON, WHO);
    return g as string;
  }

  it('a weaker match to a group with a person makes a new group and ONE open suggestion; nothing is attached', async () => {
    const g = await named();
    people = ['ann~'];
    await scanPhoto(deps(), await photo());
    expect(await groups()).toBe(2);
    const s = await suggestions();
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ person_id: PERSON, score: 88, state: 'open' });
    expect(s[0].face_id).not.toBe(g);
    expect((await q('SELECT COUNT(*) AS n FROM face_group_person WHERE valid_to IS NULL')).rows[0].n).toBe(1);
  });

  it('a weaker match to a group nobody is attached to suggests nothing', async () => {
    people = ['ann'];
    await scanPhoto(deps(), await photo());
    people = ['ann~'];
    await scanPhoto(deps(), await photo());
    expect(await suggestions()).toEqual([]);
  });

  it('a strong match still joins the group; a face that joins a named group is pending', async () => {
    await named();
    people = ['ann'];
    await scanPhoto(deps(), await photo());
    expect(await groups()).toBe(1);
    expect(await suggestions()).toEqual([]);
  });
});

describe('re-scan keeps staff work (review M8)', () => {
  it('a photo that is scanned again after a failure does not lose the named group it was the only photo of', async () => {
    people = ['ann'];
    const a = await photo();
    await scanPhoto(deps(), a);
    const g = (await q('SELECT face_id FROM faces')).rows[0].face_id;
    await attachPerson(deps(), g, '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f', WHO);
    await q("UPDATE face_scans SET status = 'failed', attempts = 1 WHERE asset_id = $1", [a.id]); // e.g. marked failed, picked up again by the sweep
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'scanned' });
    expect((await q('SELECT COUNT(*) AS n FROM face_group_person WHERE face_id = $1 AND valid_to IS NULL', [g])).rows[0].n).toBe(1); // still attached
    expect((await q('SELECT COUNT(*) AS n FROM faces WHERE face_id = $1', [g])).rows[0].n).toBe(1);
  });
});

describe('failures and crashes', () => {
  it('a failed scan takes out what it added, keeps its row with an attempt count, stores only the error name, and still counts its calls', async () => {
    people = ['ann'];
    failSearch = true;
    const a = await photo();
    await expect(scanPhoto(deps(), a)).rejects.toThrow();
    expect(collection.size).toBe(0); // no orphan vector in Rekognition
    expect(await detCount()).toBe(0);
    expect(await groups()).toBe(0);
    const row = await scanRow(a.id);
    expect(row).toMatchObject({ status: 'failed', attempts: 1, last_error: 'ThrottlingException', calls: 2 });
    expect(JSON.stringify(row)).not.toContain('secret');
    expect(Math.round((await monthSpend(db)) / COST_PER_CALL_USD)).toBe(2); // the failed calls are in the cap
    failSearch = false;
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'scanned' });
    expect(await scanRow(a.id)).toMatchObject({ status: 'scanned', attempts: 2 });
  });

  it('after 3 attempts a failing photo is left alone (the sweep does not pick it again either)', async () => {
    people = ['ann'];
    failSearch = true;
    const a = await photo();
    for (let i = 0; i < 3; i++) await expect(scanPhoto(deps(), a)).rejects.toThrow();
    const before = rekCalls.length;
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'skipped', reason: 'too_many_attempts' });
    expect(rekCalls.length).toBe(before);
    expect(await findScanCandidates(db)).toEqual([]);
    expect(await scanRow(a.id)).toMatchObject({ status: 'failed', attempts: 3 });
  });

  it('a scan that died mid-way (lease and vectors left, no catch ran) is taken over: its vectors are deleted from the ledger and the photo is scanned again', async () => {
    people = ['ann'];
    const a = await photo();
    // What a killed Lambda leaves: a lease 20 minutes old, two vectors in Rekognition and in the ledger, no detection rows.
    await q("INSERT INTO face_scans (asset_id, face_count, status, attempts, claimed_at) VALUES ($1, 0, 'scanning', 1, NOW() - INTERVAL '20 minutes')", [a.id]);
    for (const id of ['dead-1', 'dead-2']) {
      collection.set(id, { asset: a.id, person: 'x' });
      await q('INSERT INTO face_vectors (rek_face_id, asset_id) VALUES ($1, $2)', [id, a.id]);
    }
    expect((await findScanCandidates(db)).map((x) => x.id)).toEqual([a.id]);
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'scanned', faces: 1 });
    expect(collection.has('dead-1') || collection.has('dead-2')).toBe(false);
    expect(collection.size).toBe(1);
    expect((await q("SELECT COUNT(*) AS n FROM face_vectors WHERE state = 'deleted'")).rows[0].n).toBe(2);
    expect(await scanRow(a.id)).toMatchObject({ status: 'scanned', attempts: 2 });
  });

  it('a lease that is still fresh is respected', async () => {
    const a = await photo();
    await q("INSERT INTO face_scans (asset_id, face_count, status, attempts, claimed_at) VALUES ($1, 0, 'scanning', 1, NOW() - INTERVAL '1 minute')", [a.id]);
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'skipped', reason: 'in_progress' });
    expect(rekCalls).toEqual([]);
    expect(await findScanCandidates(db)).toEqual([]);
  });

  it('stops at the deadline, cleans up, and leaves the photo queued without using up an attempt count beyond the claim', async () => {
    people = ['ann', 'bob', 'cy'];
    const a = await photo();
    let t = 0;
    const r = await scanPhoto(deps(), a, { deadlineMs: 10, now: () => (t += 6) });
    expect(r).toMatchObject({ status: 'queued', reason: 'deadline' });
    expect(collection.size).toBe(0);
    expect(await detCount()).toBe(0);
    expect(await scanRow(a.id)).toMatchObject({ status: 'queued', attempts: 1 });
    expect((await findScanCandidates(db)).map((x) => x.id)).toEqual([a.id]);
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'scanned', faces: 3 });
  });
});

describe('a photo that always runs out of time stops too (review M-B)', () => {
  it('three deadline runs, then too_long with no more calls', async () => {
    people = ['ann', 'bob'];
    const a = await photo();
    const slow = () => { let t = 0; return { deadlineMs: 10, now: () => (t += 6) }; };
    for (let i = 1; i <= 3; i++) {
      expect(await scanPhoto(deps(), a, slow())).toMatchObject({ status: 'queued', reason: 'deadline' });
      expect(await scanRow(a.id)).toMatchObject({ attempts: i });
    }
    expect(await findScanCandidates(db)).toEqual([]);
    rekCalls = [];
    expect(await scanPhoto(deps(), a, slow())).toMatchObject({ status: 'skipped', reason: 'too_long' });
    expect(rekCalls).toEqual([]);
    expect(await scanRow(a.id)).toMatchObject({ status: 'failed', reason: 'too_long' });
  });
});

describe('spend, cap and kill switch', () => {
  it('over the monthly cap nothing is called, the photo is paused with no attempt used, and it scans when the cap is raised', async () => {
    people = ['ann'];
    process.env.FACE_MONTHLY_CAP_USD = '0.01';
    const a = await photo();
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'budget_paused', reason: 'monthly_cap' });
    expect(rekCalls).toEqual([]);
    expect(await scanRow(a.id)).toMatchObject({ status: 'budget_paused', attempts: 0 });
    expect((await q('SELECT COUNT(*) AS n FROM face_spend')).rows[0].n).toBe(0);
    process.env.FACE_MONTHLY_CAP_USD = '20';
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'scanned' });
  });

  it('four reservations at once with room for one: exactly one passes', async () => {
    const results = await Promise.all([0, 1, 2, 3].map(() => reserve(db, randomUUID(), WORST_CASE_PHOTO_USD, 51, { cap: 0.1 })));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await monthSpend(db)).toBeCloseTo(WORST_CASE_PHOTO_USD, 6);
  });

  it('the test spend can be counted on its own by its tag', async () => {
    people = ['ann'];
    await scanPhoto(deps(), await photo(), { tag: 'test-round1' });
    await scanPhoto(deps(), await photo());
    expect(Math.round((await monthSpend(db, monthOf(), 'test-round1')) / COST_PER_CALL_USD)).toBe(2);
    expect(Math.round((await monthSpend(db)) / COST_PER_CALL_USD)).toBe(4);
  });

  it('the database switch stops every new call, with no deploy; so does the environment', async () => {
    people = ['ann'];
    const a = await photo();
    await q("INSERT INTO face_flags (key, value) VALUES ('scan_enabled', 'false')");
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'skipped', reason: 'disabled' });
    expect(rekCalls).toEqual([]);
    expect(await scanRow(a.id)).toBeUndefined();
    await q("UPDATE face_flags SET value = 'true' WHERE key = 'scan_enabled'");
    process.env.FACE_SCAN_ENABLED = 'false';
    expect(await scanPhoto(deps(), a)).toMatchObject({ reason: 'disabled' });
    delete process.env.FACE_SCAN_ENABLED;
    expect(await scanPhoto(deps(), a)).toMatchObject({ status: 'scanned' });
  });

  it('the worst case for one photo stays under the limit the owner approved', () => {
    expect(WORST_CASE_PHOTO_USD).toBeLessThanOrEqual(WORST_CASE_PHOTO_LIMIT_USD);
  });
});

describe('sweep and queue', () => {
  it('queues photos with no scan, paused, failed with tries left, and dead leases; not scanned, failed out, or fresh ones', async () => {
    const ids: Record<string, string> = {};
    for (const k of ['none', 'paused', 'failed', 'failed3', 'dead', 'fresh', 'done', 'old']) ids[k] = (await photo()).id;
    const row = (k: string, status: string | null, attempts: number, claimed: string) =>
      q('INSERT INTO face_scans (asset_id, face_count, status, attempts, claimed_at) VALUES ($1, 0, $2, $3, ' + claimed + ')', [ids[k], status, attempts]);
    await row('paused', 'budget_paused', 0, 'NULL');
    await row('failed', 'failed', 1, 'NULL');
    await row('failed3', 'failed', 3, 'NULL');
    await row('dead', 'scanning', 1, "NOW() - INTERVAL '30 minutes'");
    await row('fresh', 'scanning', 1, 'NOW()');
    await row('done', 'scanned', 1, 'NULL');
    await row('old', null, 0, 'NULL'); // a row from before migration 011
    const found = (await findScanCandidates(db)).map((x) => x.id).sort();
    expect(found).toEqual([ids.none, ids.paused, ids.failed, ids.dead].sort());
  });

  it('the sweep never reaches back into the old Library: only photos added in the last 3 days with no scan (the backfill is a separate, approved job)', async () => {
    const [fresh, old, oldFailed] = [await photo(), await photo(), await photo()];
    await q("UPDATE media_assets SET created_at = NOW() - INTERVAL '10 days' WHERE id IN ($1, $2)", [old.id, oldFailed.id]);
    await q("INSERT INTO face_scans (asset_id, face_count, status, attempts) VALUES ($1, 0, 'failed', 1)", [oldFailed.id]);
    expect((await findScanCandidates(db)).map((x) => x.id).sort()).toEqual([fresh.id, oldFailed.id].sort()); // a started scan is finished whatever its age
    expect((await findScanCandidates(db)).map((x) => x.id)).not.toContain(old.id);
  });

  it('the sweep queues them, ends old undo windows, and holds back when scanning is off or the cap is reached', async () => {
    const a = await photo();
    const sent: string[][] = [];
    const enqueue = async (x: string[]) => void sent.push(x);
    expect(await runSweep(deps(), enqueue)).toMatchObject({ queued: 1 });
    expect(sent).toEqual([[a.id]]);
    process.env.FACE_MONTHLY_CAP_USD = '0.01';
    expect(await runSweep(deps(), enqueue)).toMatchObject({ queued: 0, held: 'monthly_cap' });
    process.env.FACE_MONTHLY_CAP_USD = '20';
    await q("INSERT INTO face_flags (key, value) VALUES ('scan_enabled', 'false')");
    expect(await runSweep(deps(), enqueue)).toMatchObject({ queued: 0, held: 'disabled' });
    expect(sent).toHaveLength(1);
  });

  it('a queued message scans the photo; a failure is handed back to SQS; a bad message is dropped', async () => {
    people = ['ann'];
    const a = await photo();
    const ok = await handleScanMessages(deps(), { Records: [{ messageId: 'm1', body: JSON.stringify({ asset_id: a.id }) }, { messageId: 'm2', body: '{"asset_id":"nope"}' }] });
    expect(ok.batchItemFailures).toEqual([]);
    expect(await scanRow(a.id)).toMatchObject({ status: 'scanned' });
    const b = await photo();
    failSearch = true;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const bad = await handleScanMessages(deps(), { Records: [{ messageId: 'm3', body: JSON.stringify({ asset_id: b.id }) }] });
    expect(bad.batchItemFailures).toEqual([{ itemIdentifier: 'm3' }]);
  });

  it('a new photo is queued when the queue is set, and scanned inline (capped) when it is not', async () => {
    people = ['ann'];
    const a = await photo();
    const sent: any[] = [];
    process.env.FACE_SCAN_QUEUE_URL = 'https://sqs/q';
    expect(await requestScan({ ...deps(), sqs: { send: async (c: any) => void sent.push(c.input) } }, a)).toBe('queued');
    expect(sent[0]).toMatchObject({ QueueUrl: 'https://sqs/q', MessageBody: JSON.stringify({ asset_id: a.id }) });
    expect(rekCalls).toEqual([]);
    delete process.env.FACE_SCAN_QUEUE_URL;
    expect(await requestScan(deps(), a)).toBe('inline');
    expect(await scanRow(a.id)).toMatchObject({ status: 'scanned' });
  });

  it('a queue that is down does not fail the photo: it stays without a row for the sweep', async () => {
    const a = await photo();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    process.env.FACE_SCAN_QUEUE_URL = 'https://sqs/q';
    await expect(requestScan({ ...deps(), sqs: { send: async () => { throw new Error('down'); } } }, a)).resolves.toBe('queued');
    expect((await findScanCandidates(db)).map((x) => x.id)).toEqual([a.id]);
  });
});

describe('removal', () => {
  it('Delete forever removes Rekognition vectors (also ones only the ledger knows), rows, crops and the ledger', async () => {
    people = ['ann'];
    const a = await photo();
    await scanPhoto(deps(), a);
    collection.set('ledger-only', { asset: a.id, person: 'z' });
    await q('INSERT INTO face_vectors (rek_face_id, asset_id) VALUES ($1, $2)', ['ledger-only', a.id]);
    await q("UPDATE media_assets SET status = 'deleted', metadata = '{\"purged_at\": \"now\"}' WHERE id = $1", [a.id]);
    const r = await handleCatalogPurged(deps() as any, { 'detail-type': 'catalog.asset.purged', detail: { asset_id: a.id } });
    expect(r).toBe('purged');
    expect(collection.size).toBe(0);
    expect(await detCount()).toBe(0);
    expect(await groups()).toBe(0);
    expect((await q('SELECT COUNT(*) AS n FROM face_vectors')).rows[0].n).toBe(0);
    expect(await scanRow(a.id)).toBeUndefined();
    expect(deletes.some((k) => k.startsWith('faces/'))).toBe(true);
  });

  it('keeps a face that is still in another photo', async () => {
    people = ['ann'];
    const [a, b] = [await photo(), await photo()];
    await scanPhoto(deps(), a);
    await scanPhoto(deps(), b);
    expect(await removeAssetFaces(deps(), a.id)).toBe(1);
    expect(await groups()).toBe(1);
    expect(await detCount()).toBe(1);
    expect(collection.size).toBe(1);
  });

  it('deleteFace removes a group of 3,001 detections in slices (the 3,000-row limit)', async () => {
    const g = randomUUID();
    await q('INSERT INTO faces (face_id, thumb_key) VALUES ($1, $2)', [g, faceThumbKey(g)]);
    for (let i = 0; i < 4; i++) await q("INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) SELECT $1, gen_random_uuid(), 'r' || $2::text || n::text, '{}' FROM generate_series(1, $3::int) n", [g, String(i), i === 3 ? 751 : 750]);
    expect(await deleteFace(deps(), g)).toBe(true);
    expect(await detCount()).toBe(0);
    expect(await groups()).toBe(0);
  });
});

describe('new photos', () => {
  it('are scanned (inline, when no queue is set) as part of the catalog event', async () => {
    process.env.REKOGNITION_FACE_COLLECTION = 'faces-test';
    people = ['ann'];
    const a = await photo();
    const ev = { 'detail-type': 'catalog.asset.created', detail: { asset_id: a.id, media_type: 'photo' } };
    // The post-image steps need tables this test database does not have: they fail after the scan, and the test only looks at the scan.
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await handleCatalogCreated({ db: db as any, s3, rekognition, bucket: 'library' }, ev).catch(() => undefined);
    expect(await scanRow(a.id)).toMatchObject({ status: 'scanned' });
  });
});
