import { addAsset, addTag, makeQuery, newState, type FakeState } from './fakeDb';

let s: FakeState;
jest.mock('../src/db/client', () => ({ db: { query: (...a: unknown[]) => (global as any).__q(...a) } }));

import { InvalidTagError, addAutoTags, changeAssetTags, normalizeTagList, normalizeTagName, resolveTags } from '../src/tags';

beforeEach(() => {
  s = newState();
  (global as any).__q = makeQuery(s);
});

describe('normalizeTagName', () => {
  it.each([
    ['Soccer', 'soccer'],
    ['  Spring   2026 ', 'spring 2026'],
    ['GOAL\tKick', 'goal kick'],
    ['Caf\u0065\u0301', 'caf\u00e9'],
  ])('%j becomes %j', (raw, name) => {
    expect(normalizeTagName(raw)).toBe(name);
  });

  it.each([[''], ['   '], [3], [null], ['x'.repeat(61)]])('rejects %j', (raw) => {
    expect(() => normalizeTagName(raw)).toThrow(InvalidTagError);
  });

  it('accepts exactly 60 characters', () => {
    expect(normalizeTagName('x'.repeat(60))).toHaveLength(60);
  });
});

describe('normalizeTagList', () => {
  it('drops duplicates that differ only by case or spaces, keeping the first label', () => {
    expect(normalizeTagList(['Goal', ' goal ', 'GOAL', 'Team  A'])).toEqual([
      { name: 'goal', label: 'Goal' },
      { name: 'team a', label: 'Team A' },
    ]);
  });
  it('refuses a non-list and more than 50 items', () => {
    expect(() => normalizeTagList('goal')).toThrow(InvalidTagError);
    expect(() => normalizeTagList(Array.from({ length: 51 }, (_, i) => `t${i}`))).toThrow(InvalidTagError);
  });
});

describe('resolveTags', () => {
  it('creates missing tags once and finds existing ones', async () => {
    addTag(s, 'goal', { label: 'Goal' });
    const got = await resolveTags(normalizeTagList(['Goal', 'Kickoff']));
    expect(got.map((t) => t.name).sort()).toEqual(['goal', 'kickoff']);
    expect(s.tags).toHaveLength(2);
  });
  it('does not create when create is false', async () => {
    expect(await resolveTags(normalizeTagList(['nope']), { create: false })).toEqual([]);
    expect(s.tags).toHaveLength(0);
  });
  it('follows a merged tag to the tag it was merged into', async () => {
    const keep = addTag(s, 'goal');
    addTag(s, 'goals', { merged_into: keep.id });
    const got = await resolveTags(normalizeTagList(['goals']));
    expect(got.map((t) => t.name)).toEqual(['goal']);
  });
});

describe('changeAssetTags', () => {
  it('writes the link and the JSON copy together, lowercase and sorted', async () => {
    const a = addAsset(s);
    const tags = await resolveTags(normalizeTagList(['Soccer', 'Goal']));
    const r = await changeAssetTags(a.id, { add: tags }, { source: 'manual', jsonTags: [] });
    expect(r).toEqual({ added: expect.arrayContaining(['goal', 'soccer']), removed: [], tags: ['goal', 'soccer'] });
    expect(a.tags).toEqual(['goal', 'soccer']);
    expect(s.links).toHaveLength(2);
  });

  it('reports only real changes', async () => {
    const a = addAsset(s);
    const [goal] = await resolveTags(normalizeTagList(['goal']));
    await changeAssetTags(a.id, { add: [goal] }, { source: 'manual', jsonTags: [] });
    const again = await changeAssetTags(a.id, { add: [goal] }, { source: 'manual', jsonTags: ['goal'] });
    expect(again.added).toEqual([]);
    const gone = await changeAssetTags(a.id, { remove: [goal] }, { source: 'manual', jsonTags: ['goal'] });
    expect(gone.removed).toEqual(['goal']);
    expect(a.tags).toEqual([]);
  });

  it('first edit keeps the tags that only exist in the JSON list (before the backfill)', async () => {
    const a = addAsset(s, { tags: ['Person', 'outdoors'] });
    const [goal] = await resolveTags(normalizeTagList(['goal']));
    const r = await changeAssetTags(a.id, { add: [goal] }, { source: 'manual', jsonTags: a.tags });
    expect(r.added).toEqual(['goal']);
    expect(a.tags).toEqual(['goal', 'outdoors', 'person']);
    expect(s.links.filter((l) => l.source === 'auto')).toHaveLength(2);
  });

  it('a manual tag wins over an auto tag with the same name', async () => {
    const a = addAsset(s);
    await addAutoTags(a.id, ['Person']);
    expect(s.links[0].source).toBe('auto');
    const [person] = await resolveTags(normalizeTagList(['person']));
    await changeAssetTags(a.id, { add: [person] }, { source: 'manual', jsonTags: ['person'] });
    expect(s.links).toHaveLength(1);
    expect(s.links[0].source).toBe('manual');
  });

  it('replace removes the tags that are not in the new list', async () => {
    const a = addAsset(s);
    const both = await resolveTags(normalizeTagList(['a', 'b']));
    await changeAssetTags(a.id, { add: both }, { source: 'manual', jsonTags: [] });
    const [b, c] = await resolveTags(normalizeTagList(['b', 'c']));
    const r = await changeAssetTags(a.id, { add: [b, c], replace: true }, { source: 'manual', jsonTags: ['a', 'b'] });
    expect(r.removed).toEqual(['a']);
    expect(a.tags).toEqual(['b', 'c']);
  });
});

describe('addAutoTags', () => {
  it('links Rekognition labels as auto and leaves the JSON copy alone', async () => {
    const a = addAsset(s, { tags: ['person'] });
    await addAutoTags(a.id, ['person', 'Raft']);
    expect(s.links.map((l) => l.source)).toEqual(['auto', 'auto']);
    expect(a.tags).toEqual(['person']);
  });
  it('never throws (the photo is cataloged either way)', async () => {
    (global as any).__q = async () => {
      throw new Error('relation "tags" does not exist');
    };
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(addAutoTags('x', ['person'])).resolves.toBeUndefined();
  });
});
