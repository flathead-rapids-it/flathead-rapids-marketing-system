import { addAsset, addTag, makeQuery, newState, type FakeState } from './fakeDb';

let s: FakeState;
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => (global as any).__q(...a) } }));

import { AUTO_CLUB_TAGS, deriveClubTags } from '../src/clubTags';
import { changeAssetTags, resolveTags, normalizeTagList, syncClubTags } from '../src/tags';

const person = (n: number, area = 0.05) => ({ Name: 'Person', Confidence: 99, Instances: Array.from({ length: n }, () => ({ BoundingBox: { Width: area, Height: 1 } })) });
const label = (Name: string, Confidence: number) => ({ Name, Confidence });
const face = (Width: number, over: Record<string, unknown> = {}) => ({ BoundingBox: { Width }, Quality: { Sharpness: 10 }, ...over });
const smile = { Smile: { Value: true, Confidence: 99 } };

describe('deriveClubTags', () => {
  it('gives nothing for a photo with nothing club-like (generic labels only)', () => {
    expect(deriveClubTags([label('Clothing', 99), label('Shoe', 99), label('Transportation', 99)], [])).toEqual([]);
  });
  it('soccer, ball and kids from labels; ball only with a person in the photo', () => {
    expect(deriveClubTags([person(2), label('Soccer Ball', 99), label('Boy', 95)], [face(0.03)])).toEqual(['soccer', 'ball', 'kids']);
    expect(deriveClubTags([label('Soccer Ball', 99)], [])).toEqual(['soccer']);
  });
  it('does not tag a ball below 95 or a smile on a tiny or blurred face', () => {
    expect(deriveClubTags([person(1), label('Soccer Ball', 83)], [])).not.toContain('ball');
    expect(deriveClubTags([], [face(0.01, smile)])).not.toContain('smiling');
    expect(deriveClubTags([], [face(0.03, { ...smile, Quality: { Sharpness: 2 } })])).not.toContain('smiling');
    expect(deriveClubTags([], [face(0.03, smile)])).toContain('smiling');
  });
  it('group shot (8+ faces), portrait (1-2 people, big face), wide shot (small people), huddle', () => {
    expect(deriveClubTags([person(9)], Array.from({ length: 9 }, () => face(0.03)))).toContain('group shot');
    expect(deriveClubTags([person(1)], [face(0.13)])).toContain('portrait');
    expect(deriveClubTags([person(10)], [face(0.13)])).not.toContain('portrait');
    expect(deriveClubTags([person(20, 0.005)], [])).toContain('wide shot');
    expect(deriveClubTags([person(5, 0.05), label('Huddle', 95)], [])).toContain('huddle');
  });
  it('never makes a role, mood or shot type it cannot see', () => {
    const all = deriveClubTags([person(6), label('Kicking', 58), label('Glove', 99), label('Crowd', 97)], [face(0.03)]);
    for (const t of ['action shot', 'goalkeeper', 'referee', 'coach', 'spectator', 'funny', 'blurry']) expect(all).not.toContain(t);
  });
});

describe('portal group list', () => {
  it('lists every auto club tag under auto', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../../../apps/marketing-portal/lib/tagGroups.ts'), 'utf8');
    const autos = [...src.matchAll(/auto: \[([^\]]*)\]/g)].flatMap((m: RegExpMatchArray) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
    expect(autos.sort()).toEqual([...AUTO_CLUB_TAGS].sort());
  });
});

describe('syncClubTags', () => {
  beforeEach(() => {
    s = newState();
    (global as any).__q = makeQuery(s);
  });
  const setup = async (names: { name: string; source: 'auto' | 'manual' }[]) => {
    const a = addAsset(s, { tags: names.map((n) => n.name) });
    for (const n of names) {
      const [t] = await resolveTags(normalizeTagList([n.name]));
      await changeAssetTags(a.id, { add: [t] }, { source: n.source, syncJson: false });
    }
    return a;
  };
  const linkNames = (id: string) => s.links.filter((l) => l.asset_id === id).map((l) => `${s.tags.find((t) => t.id === l.tag_id).name}:${l.source}`).sort();

  it('replaces raw auto labels by club tags and keeps manual tags', async () => {
    const a = await setup([{ name: 'clothing', source: 'auto' }, { name: 'soccer', source: 'auto' }, { name: 'goalkeeper', source: 'manual' }, { name: 'shoe', source: 'manual' }]);
    const r = await syncClubTags(a.id, ['soccer', 'kids'], { jsonTags: a.tags });
    expect(r).toEqual({ add: ['kids'], retire: ['clothing'], skipped_removed: [] });
    expect(linkNames(a.id)).toEqual(['goalkeeper:manual', 'kids:auto', 'shoe:manual', 'soccer:auto']);
    expect(s.assets.get(a.id).tags).toEqual(['goalkeeper', 'kids', 'shoe', 'soccer']);
  });
  it('does not add a tag a person removed from that photo', async () => {
    const a = await setup([{ name: 'person', source: 'auto' }]);
    s.activity.push({ asset_id: a.id, action: 'tag_removed', diff: { tags: ['Kids'] } });
    const r = await syncClubTags(a.id, ['kids', 'soccer']);
    expect(r.skipped_removed).toEqual(['kids']);
    expect(linkNames(a.id)).toEqual(['soccer:auto']);
  });
  it('a manual tag with a club name stays manual', async () => {
    const a = await setup([{ name: 'smiling', source: 'manual' }]);
    await syncClubTags(a.id, ['smiling']);
    expect(linkNames(a.id)).toEqual(['smiling:manual']);
    await syncClubTags(a.id, []);
    expect(linkNames(a.id)).toEqual(['smiling:manual']);
  });
  it('dry run writes nothing', async () => {
    const a = await setup([{ name: 'clothing', source: 'auto' }]);
    const before = JSON.stringify(s.links);
    const r = await syncClubTags(a.id, ['kids'], { dryRun: true });
    expect(r.add).toEqual(['kids']);
    expect(JSON.stringify(s.links)).toBe(before);
  });
});
