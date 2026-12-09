import * as fs from 'fs';
import * as path from 'path';
import { ApiError } from '../lib/api';
import { campaignCountText, campaignListOf } from '../lib/campaigns';

describe('campaign list answer', () => {
  it('returns the campaigns of a good answer', () => {
    expect(campaignListOf({ data: [{ id: 'a' }], total: 1 })).toEqual([{ id: 'a' }]);
    expect(campaignListOf({ data: [], total: 0 })).toEqual([]);
  });
  it('throws a visible error when the answer has no data list', () => {
    for (const bad of [{}, null, undefined, { data: null }, { data: {} }, { items: [] }, 'x']) {
      expect(() => campaignListOf(bad)).toThrow(ApiError);
    }
  });
});

describe('campaign count line', () => {
  it('says none yet instead of a bare zero', () => {
    expect(campaignCountText(true, 0)).toBe('Loading…');
    expect(campaignCountText(false, 0)).toBe('No campaigns yet.');
    expect(campaignCountText(false, 1)).toBe('1 campaign');
    expect(campaignCountText(false, 3)).toBe('3 campaigns');
  });
});

describe('Campaigns page', () => {
  const src = fs.readFileSync(path.join(__dirname, '../components/Campaigns.tsx'), 'utf8');
  it('reads the list through campaignListOf, so a bad answer shows an error with Try again', () => {
    expect(src).toMatch(/setList\(campaignListOf<Campaign>\(await api\.campaigns\(/);
    expect(src).not.toMatch(/setList\(\(await api\.campaigns\([^)]*\)\)\.data\)/);
  });
});
