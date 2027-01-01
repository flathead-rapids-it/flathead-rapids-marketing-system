/**
 * Source-page drift. No manual step.
 *
 * Default run (CI, offline): the lock file lists every source the table cites, and no rule cites an unknown one.
 * AD_SPECS_DRIFT=check   fetch every hashed page, compare to the lock, FAIL if any text changed.
 *                        The nightly workflow (.github/workflows/ad-specs-drift.yml) runs this.
 * AD_SPECS_DRIFT=record  fetch each page twice and rewrite sources.lock.json. Run it after you have read
 *                        a failing page and updated the rules.
 *
 * Unit tests make no network calls unless AD_SPECS_DRIFT is set.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SLOTS, SOURCES } from '../src/index';
import { fetchText, recordEntry, sha256, type Lock } from './drift-lib';

const LOCK = join(__dirname, '..', 'sources.lock.json');
const mode = process.env.AD_SPECS_DRIFT;

function readLock(): Lock {
  return JSON.parse(readFileSync(LOCK, 'utf8')) as Lock;
}

describe('sources.lock.json (offline)', () => {
  test('has an entry for every source, and none extra', () => {
    expect(Object.keys(readLock()).sort()).toEqual(Object.keys(SOURCES).sort());
  });

  test('every rule cites a source that exists', () => {
    for (const s of SLOTS)
      for (const r of s.rules) if (r.tag !== 'house') expect(SOURCES[r.source]?.url).toBe(r.source_url);
  });

  test('every source is cited by at least one rule (no dead pages)', () => {
    const used = new Set(SLOTS.flatMap((s) => s.rules.map((r) => r.source)));
    for (const id of Object.keys(SOURCES)) expect(used.has(id)).toBe(true);
  });

  test('unfetchable and unstable entries say why', () => {
    for (const e of Object.values(readLock())) if (e.status !== 'hashed') expect(e.reason.length).toBeGreaterThan(3);
  });
});

const live = mode === 'check' || mode === 'record' ? describe : describe.skip;

live('live pages (AD_SPECS_DRIFT)', () => {
  jest.setTimeout(20 * 60_000);

  if (mode === 'record') {
    test('record', async () => {
      const today = new Date().toISOString().slice(0, 10);
      const lock: Lock = {};
      for (const id of Object.keys(SOURCES).sort()) lock[id] = await recordEntry(SOURCES[id].url, today);
      writeFileSync(LOCK, JSON.stringify(lock, null, 2) + '\n');
    });
  } else {
    test('no hashed source page changed', async () => {
      const lock = readLock();
      const changed: string[] = [];
      for (const [id, e] of Object.entries(lock)) {
        if (e.status !== 'hashed') continue;
        let now = await fetchText(SOURCES[id].url);
        // Some pages (TikTok) occasionally serve a variant: a real change must persist over 3 fetches.
        for (let i = 0; i < 2 && now.ok && sha256(now.text) !== e.sha256; i++) now = await fetchText(SOURCES[id].url);
        if (!now.ok) changed.push(`${id}: could not fetch (${now.reason}); was readable on ${e.recorded_on}`);
        else if (sha256(now.text) !== e.sha256) changed.push(`${id}: text changed since ${e.recorded_on} ${SOURCES[id].url}`);
      }
      expect(changed).toEqual([]);
    });
  }
});
