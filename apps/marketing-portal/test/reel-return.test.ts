import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReturn, returnHref, returnQuery } from '../lib/reel-draft';

const C = '22222222-2222-4222-8222-222222222222';
const P = '11111111-1111-4111-8111-111111111111';

describe('the way back from the Reel maker to a campaign post', () => {
  it('reads campaign and post from the address, and needs both to be ids', () => {
    expect(parseReturn(`?campaign=${C}&post=${P}`)).toEqual({ campaign: C, post: P });
    expect(parseReturn(`?step=music&campaign=${C.toUpperCase()}&post=${P}&from=x`)).toEqual({ campaign: C, post: P });
    expect(parseReturn(`?campaign=${C}`)).toBeNull();
    expect(parseReturn(`?campaign=nope&post=${P}`)).toBeNull();
    expect(parseReturn(`?campaign=${C}&post=../../x`)).toBeNull();
    expect(parseReturn('')).toBeNull();
  });

  it('reads the objective and item pair first, and still reads the old campaign pair', () => {
    expect(parseReturn(`?objective=${C}&item=${P}`)).toEqual({ campaign: C, post: P, objective: true });
    expect(parseReturn(`?objective=${C}&item=nope`)).toBeNull();
    expect(parseReturn(`?objective=${C}&item=${P}&campaign=${P}&post=${C}`)).toEqual({ campaign: C, post: P, objective: true });
    expect(returnQuery({ campaign: C, post: P, objective: true })).toBe(`&objective=${C}&item=${P}`);
    expect(returnHref({ campaign: C, post: P, objective: true })).toBe(`/objectives/?id=${C}&tab=posts&item=${P}`);
  });

  it('carries the pair to the next address, or adds nothing', () => {
    expect(returnQuery({ campaign: C, post: P })).toBe(`&campaign=${C}&post=${P}`);
    expect(returnQuery(null)).toBe('');
  });

  it('lands on the post, or on the campaign for its own post', () => {
    expect(returnHref({ campaign: C, post: P })).toBe(`/campaigns/?id=${C}&post=${P}`);
    expect(returnHref({ campaign: C, post: C })).toBe(`/campaigns/?id=${C}`);
  });
});

describe('the screens', () => {
  const src = (f: string) => readFileSync(join(__dirname, '..', 'components', f), 'utf8');
  it('the maker keeps the pair when the Reel is made', () => {
    expect(src('ReelBuilder.tsx')).toContain('returnQuery(parseReturn(window.location.search))');
  });
  it('the Reel page attaches to the post, using the campaign call for its own post', () => {
    const t = src('ReelDetail.tsx');
    expect(t).toContain('api.setPostReel(to.campaign, to.post, input)');
    expect(t).toContain('api.setCampaignReel(to.campaign, input)');
    expect(t).toContain('router.push(returnHref(to))');
    expect(t).toContain('objectivesApi(api).setReel(to.campaign, to.post, reelId)');
    expect(t).toContain("Add to the post");
  });
  it('without a pair, Post this Reel asks which objective gets it', () => {
    const t = src('ReelDetail.tsx');
    expect(t).toContain('setChoosing(true)');
    expect(t).toContain('<ReelToObjective');
    expect(t).not.toContain('/campaigns/?reel=');
  });
  it('a Reel post of an objective offers to make a Reel for itself', () => {
    expect(src('objective/ReelAttach.tsx')).toContain('/reels/new/?objective=${encodeURIComponent(objectiveId)}&item=${encodeURIComponent(item.id)}');
  });
});
