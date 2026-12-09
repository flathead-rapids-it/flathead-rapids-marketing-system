import { TAG_GROUPS, groupTags, quickAdd } from '../lib/tagGroups';

describe('tag groups', () => {
  it('puts known tags in their group, the rest under Other, and leaves empty groups out', () => {
    const g = groupTags([{ name: 'smiling' }, { name: 'soccer' }, { name: 'grass' }, { name: 'portrait' }]);
    expect(g.map((x) => [x.id, x.items.map((i) => i.name)])).toEqual([['shot', ['portrait']], ['mood', ['smiling']], ['sport', ['soccer']], ['other', ['grass']]]);
  });
  it('offers the role tags for hand tagging, and never lists a tag the photo already has', () => {
    const q = quickAdd(['goalkeeper']);
    expect(q.find((x) => x.id === 'role')?.names).toEqual(['field player', 'referee', 'coach', 'spectator']);
  });
  it('has no tag in two groups', () => {
    const all = TAG_GROUPS.flatMap((g) => [...g.auto, ...g.byHand]);
    expect(new Set(all).size).toBe(all.length);
  });
});
