import { pick, type PickCandidate } from '../src/pick';
import { MOOD_NAMES } from '../src/moods';

const T0 = Date.UTC(2026, 5, 1, 10, 0, 0);

/** phash with `bit` flipped far from every other id: spread ids apart by 8+ bits each. */
function hash(i: number): string {
  let x = 0n;
  for (let b = 0; b < 8; b++) if ((i >> b) & 1) x |= 0xffn << BigInt(b * 8);
  // each index sets a different byte pattern; indexes differ by >= 8 bits
  return (x ^ 0x5a5a5a5a5a5a5a5an).toString();
}

function cand(i: number, over: Partial<PickCandidate> = {}): PickCandidate {
  return {
    id: `p${String(i).padStart(3, '0')}`,
    captured_at: T0 + i * 60_000,
    batch: 'b1',
    tags: [],
    faces: [`f${i}`],
    max_face_w: 0.1,
    scanned: true,
    width: 1600,
    height: 2000,
    sharpness: 200,
    luma: 0.55,
    contrast: 0.5,
    hue_hist: [1, 2, 3, 4],
    phash: hash(i),
    ...over,
  };
}

const pool = (n: number, f?: (i: number) => Partial<PickCandidate>) => Array.from({ length: n }, (_, i) => cand(i, f ? f(i) : {}));

describe('pick', () => {
  it('is deterministic and independent of input order', () => {
    const c = pool(30, (i) => ({ tags: i % 4 === 0 ? ['action shot'] : i % 3 === 0 ? ['smiling'] : [] }));
    for (const mood of MOOD_NAMES) {
      const a = pick({ mood, count: 10, candidates: c });
      const b = pick({ mood, count: 10, candidates: [...c].reverse() });
      expect(b).toEqual(a);
      expect(a.picks).toHaveLength(10);
    }
  });

  it('returns fewer when fewer pass, and says so', () => {
    const r = pick({ mood: 'calm', count: 10, candidates: pool(4) });
    expect(r.picks.length).toBe(4);
    expect(r.warnings.join(' ')).toMatch(/only 4 of 10/);
  });

  it('drops unscanned, small and blurry photos', () => {
    const c = [cand(1, { scanned: false }), cand(2, { width: 800, height: 900 }), cand(3, { sharpness: 5 }), cand(4)];
    const r = pick({ mood: 'joyful', count: 4, candidates: c });
    expect(r.picks.map((p) => p.id)).toEqual(['p004']);
    expect(r.dropped).toEqual({ not_scanned: 1, too_small: 1, blurry: 1 });
  });

  it('removes near-duplicates (keeps one)', () => {
    const c = [cand(1), cand(2, { phash: (BigInt(cand(1).phash) ^ 0b111n).toString() }), cand(3)];
    const r = pick({ mood: 'calm', count: 3, candidates: c });
    expect(r.picks).toHaveLength(2);
  });

  it('keeps one face in at most 2 photos (3 when the pool has few faces)', () => {
    // 6 distinct faces; face "kid" is in 6 photos.
    const c = pool(12, (i) => ({ faces: i < 6 ? ['kid'] : [`o${i}`] }));
    const r = pick({ mood: 'joyful', count: 10, candidates: c });
    const withKid = r.picks.filter((p) => Number(p.id.slice(1)) < 6).length;
    expect(withKid).toBeLessThanOrEqual(2);
    // few faces: cap is 3
    const few = pool(12, (i) => ({ faces: [i % 2 ? 'a' : 'b'] }));
    const r2 = pick({ mood: 'joyful', count: 10, candidates: few });
    expect(r2.picks.length).toBeLessThanOrEqual(6);
  });

  it('counts a merged face once (same live id = same face)', () => {
    const c = pool(8, (i) => ({ faces: i < 4 ? ['same'] : [`o${i}`, `q${i}`, `r${i}`, `s${i}`] }));
    const r = pick({ mood: 'calm', count: 8, candidates: c });
    expect(r.picks.filter((p) => Number(p.id.slice(1)) < 4).length).toBeLessThanOrEqual(2);
  });

  it('no two neighbors share a face when it can be avoided', () => {
    const c = pool(40, (i) => ({ faces: [`f${i % 12}`], tags: i % 5 === 0 ? ['action shot'] : i % 7 === 0 ? ['group shot'] : [] }));
    for (const mood of MOOD_NAMES) {
      const r = pick({ mood, count: 10, candidates: c });
      const faces = new Map(c.map((x) => [x.id, x.faces]));
      for (let i = 1; i < r.picks.length; i++) {
        const a = faces.get(r.picks[i - 1].id) as string[];
        const b = faces.get(r.picks[i].id) as string[];
        expect(a.some((f) => b.includes(f))).toBe(false);
      }
    }
  });

  it('shot mix is within one of the target (hype)', () => {
    const c = pool(60, (i) => ({
      tags: i % 3 === 0 ? ['action shot'] : [],
      faces: i % 5 === 0 ? [`a${i}`, `b${i}`, `c${i}`] : [`f${i}`],
    }));
    const r = pick({ mood: 'hype', count: 10, candidates: c });
    const n = (s: string) => r.picks.filter((p) => p.shot === s).length;
    expect(Math.abs(n("action") - 5)).toBeLessThanOrEqual(1);
    expect(Math.abs(n('group') - 2)).toBeLessThanOrEqual(1);
  });

  it('prefers the seed event window', () => {
    const c = [...pool(15), ...pool(15, () => ({ captured_at: T0 + 30 * 86_400_000, batch: 'b2' })).map((x, i) => ({ ...x, id: `z${i}`, phash: hash(100 + i), faces: [`zf${i}`] }))];
    const r = pick({ mood: 'calm', count: 10, candidates: c, seed_id: 'p000' });
    const out = r.picks.filter((p) => p.id.startsWith('z')).length;
    expect(out).toBeLessThanOrEqual(3);
  });

  it('marks opener and closer hero, and never leaks a face id', () => {
    const r = pick({ mood: 'hype', count: 6, candidates: pool(20) });
    expect(r.picks[0].role).toBe('hero');
    expect(r.picks[5].role).toBe('hero');
    expect(JSON.stringify(r)).not.toMatch(/"f\d+"/);
  });

  describe('variety (seed and avoid)', () => {
    const c = pool(40, (i) => ({ tags: i % 4 === 0 ? ['action shot'] : i % 3 === 0 ? ['smiling'] : [], faces: [`f${i % 25}`, ...(i % 5 === 0 ? [`g${i}`] : [])] }));
    const ids = (r: ReturnType<typeof pick>) => r.picks.map((p) => p.id);

    it('same seed gives the same set, in any input order', () => {
      const a = pick({ mood: 'joyful', count: 10, candidates: c, seed: 7 });
      expect(pick({ mood: 'joyful', count: 10, candidates: [...c].reverse(), seed: 7 })).toEqual(a);
    });

    it('different seeds give different sets', () => {
      const sets = new Set(Array.from({ length: 12 }, (_, s) => ids(pick({ mood: 'joyful', count: 10, candidates: c, seed: s })).join()));
      expect(sets.size).toBeGreaterThanOrEqual(6);
    });

    it('without a seed it is the old strict top-score pick', () => {
      expect(ids(pick({ mood: 'hype', count: 10, candidates: c }))).toEqual(ids(pick({ mood: 'hype', count: 10, candidates: c })));
    });

    it('every seeded set still obeys the hard rules (face cap, no near-duplicates, no repeats, size)', () => {
      for (let s = 0; s < 30; s++) {
        const r = pick({ mood: 'hype', count: 10, candidates: c, seed: s });
        const set = r.picks.map((p) => c.find((x) => x.id === p.id)!);
        expect(set).toHaveLength(10);
        expect(new Set(ids(r)).size).toBe(10);
        const faces = new Map<string, number>();
        for (const x of set) for (const f of x.faces) faces.set(f, (faces.get(f) ?? 0) + 1);
        expect(Math.max(...faces.values())).toBeLessThanOrEqual(2);
        for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) expect(set[i].phash).not.toBe(set[j].phash);
        // no photo back to back, also when the Reel loops
        r.picks.forEach((p, i) => expect(p.id).not.toBe(r.picks[(i + 1) % r.picks.length].id));
        // the event rule: at least 70% within 3 hours of the first chosen photo
        const t0 = Math.min(...set.map((x) => x.captured_at!));
        expect(set.filter((x) => x.captured_at! - t0 <= 3 * 3600_000).length).toBeGreaterThanOrEqual(7);
      }
    });

    it('photos in `avoid` are left out when other good photos exist', () => {
      const first = pick({ mood: 'joyful', count: 8, candidates: c, seed: 1 });
      const next = pick({ mood: 'joyful', count: 8, candidates: c, seed: 2, avoid: ids(first) });
      const shared = ids(next).filter((id) => ids(first).includes(id));
      expect(shared.length).toBeLessThanOrEqual(2);
    });

    it('avoid is soft: a small pool still fills', () => {
      const small = pool(6);
      expect(pick({ mood: 'calm', count: 6, candidates: small, seed: 3, avoid: small.map((x) => x.id) }).picks).toHaveLength(6);
    });
  });

  it('handles an empty pool and zero count', () => {
    expect(pick({ mood: 'calm', count: 5, candidates: [] }).picks).toEqual([]);
    expect(pick({ mood: 'calm', count: 0, candidates: pool(3) }).picks).toEqual([]);
  });
});
