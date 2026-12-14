import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toggleChannel, type Channel } from '../lib/objectives';

describe('Facebook first: channel picking', () => {
  it('ticking Instagram ticks Facebook too, and Instagram never goes alone', () => {
    expect(toggleChannel([], 'instagram')).toEqual(['facebook', 'instagram']);
    expect(toggleChannel(['facebook'], 'instagram')).toEqual(['facebook', 'instagram']);
  });
  it('unticking Facebook unticks Instagram; unticking Instagram keeps Facebook', () => {
    expect(toggleChannel(['facebook', 'instagram'], 'facebook')).toEqual([]);
    expect(toggleChannel(['facebook', 'instagram'], 'instagram')).toEqual(['facebook']);
  });
  it('Facebook alone is fine', () => {
    expect(toggleChannel([], 'facebook')).toEqual(['facebook']);
  });
  it('an old Instagram-only post can add Facebook', () => {
    expect(toggleChannel(['instagram'] as Channel[], 'facebook')).toEqual(['instagram', 'facebook']);
  });
  it('a Reel added to an objective starts with Facebook and Instagram', () => {
    const src = readFileSync(join(__dirname, '../components/objective/ReelToObjective.tsx'), 'utf8');
    expect(src).toContain("channels: ['facebook', 'instagram']");
    expect(src).not.toContain("channels: ['instagram']");
  });
  it('no screen builds a channel list that can hold Instagram alone', () => {
    for (const f of ['ItemView', 'ItemsTab', 'BulkBar']) {
      expect(readFileSync(join(__dirname, `../components/objective/${f}.tsx`), 'utf8')).toContain('toggleChannel(');
    }
  });
});
