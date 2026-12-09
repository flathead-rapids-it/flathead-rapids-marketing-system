import { readFileSync } from 'fs';
import { join } from 'path';
import { createApi } from '../lib/api';
import { activityText, addTag, consentSummary, removeTag, splitTyped, suggest, tagKey } from '../lib/tags';

describe('tag helpers', () => {
  it('normalizes like the API', () => expect(tagKey('  Spring   2026 ')).toBe('spring 2026'));
  it('adds a tag once, in lower case', () => {
    expect(addTag(['goal'], ' Soccer ')).toEqual(['goal', 'soccer']);
    expect(addTag(['goal'], 'GOAL')).toBeNull();
    expect(addTag([], '   ')).toBeNull();
    expect(addTag([], 'x'.repeat(61))).toBeNull();
    expect(addTag(Array.from({ length: 50 }, (_, i) => `t${i}`), 'one more')).toBeNull();
  });
  it('removes without caring about case', () => expect(removeTag(['goal', 'team'], 'GOAL')).toEqual(['team']));
  it('splits typed text at commas', () => expect(splitTyped('a, b ,, spring 2026')).toEqual(['a', 'b', 'spring 2026']));
  it('suggests names that start with the text first, and never one already on the photo', () => {
    const all = [{ name: 'goal', label: 'Goal' }, { name: 'own goal', label: 'Own goal' }, { name: 'go', label: 'Go' }, { name: 'team', label: 'Team' }];
    expect(suggest(all, 'go', ['go']).map((t) => t.name)).toEqual(['goal', 'own goal']);
    expect(suggest(all, '', ['goal'], 2).map((t) => t.name)).toEqual(['own goal', 'go']);
  });
});

describe('activityText', () => {
  it.each([
    [{ action: 'tag_added', diff: { tags: ['a', 'b'] } }, 'added a, b'],
    [{ action: 'tag_removed', diff: { tags: ['a'] } }, 'removed a'],
    [{ action: 'rating', diff: { from: 0, to: 1 } }, 'changed the rating from no rating to 1 star'],
    [{ action: 'flag', diff: { from: null, to: 'pick' } }, 'changed the flag from no flag to picked'],
    [{ action: 'collection_added', diff: { name: 'Spring' } }, 'added it to the collection Spring'],
    [{ action: 'something_new', diff: {} }, 'something new'],
  ])('%j', (row, text) => expect(activityText(row as any)).toBe(text));
});

describe('consentSummary', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const link = (consent_id: string | null) => ({ id: 'l', asset_id: 'a', player_id: 'p', consent_id });
  const rec = (over: object) => ({ id: 'c', player_id: 'p', granted: true, granted_at: null, expires_at: null, ...over });

  it('says so when no player is linked', () => expect(consentSummary([], {}, now).headline).toBe('No players are linked to this photo'));
  it('counts valid, expired, declined and missing', () => {
    const s = consentSummary(
      [link('ok'), link('old'), link('no'), link(null), link('gone')],
      { ok: rec({ expires_at: '2027-05-01T00:00:00Z' }), old: rec({ expires_at: '2026-01-01T00:00:00Z' }), no: rec({ granted: false }) },
      now
    );
    expect(s.counts).toEqual({ granted: 1, expired: 1, denied: 1, none: 2 });
    expect(s.soonestExpiry).toBe('2027-05-01T00:00:00Z');
    expect(s.headline).toBe('4 of 5 linked players without valid consent');
  });
  it('is calm when every link has valid consent', () => {
    expect(consentSummary([link('ok')], { ok: rec({}) }, now).headline).toBe('Consent on file for all 1 linked player');
  });
});

describe('client calls added in U2', () => {
  it('asks for activity and consent on the right paths', async () => {
    const f = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as Response);
    const api = createApi('https://a', async () => 't', f);
    await api.assetActivity('x y');
    await api.assetActivity('x', 'cur/sor');
    await api.assetConsentLinks('x');
    await api.consentRecord('c1');
    expect(f.mock.calls.map((c) => c[0])).toEqual([
      'https://a/catalog/v1/assets/x%20y/activity',
      'https://a/catalog/v1/assets/x/activity?cursor=cur%2Fsor',
      'https://a/consent/v1/asset-links?asset_id=x',
      'https://a/consent/v1/consent/c1',
    ]);
  });
});

describe('the detail panel', () => {
  const read = (f: string) => readFileSync(join(__dirname, `../components/${f}.tsx`), 'utf8');
  it('mounts the editors and the history, and adds no dependency', () => {
    const d = read('LibraryDetail');
    for (const part of ['<RatingFlag', '<TagEditor', '<ActivityList', '<ConsentCard']) expect(d).toContain(part);
    expect(readFileSync(join(__dirname, '../package.json'), 'utf8')).not.toContain('downshift');
  });
  it('edits only live photos (a hidden photo cannot be patched)', () => {
    expect(read('LibraryDetail')).toContain('{!hiddenView && (\n          <>\n            <RatingFlag');
  });
  it('uses 44 px targets and registers the rating keys', () => {
    expect(read('TagEditor')).toContain('min-h-11');
    expect(read('RatingFlag')).toContain('min-h-11 min-w-11');
    expect(read('RatingFlag')).toContain('useShortcuts(handlers)');
  });
});
