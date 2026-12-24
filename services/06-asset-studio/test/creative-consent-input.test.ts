import { consentForInput, consentInputFor } from '../src/creatives/master';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const M = '99999999-9999-4999-8999-999999999999';

describe('consent checker input (M1)', () => {
  it('collects assets from the source, the logo and asset_ids, without repeats', () => {
    expect(consentInputFor({ id: M, source: { kind: 'photo', asset_id: A }, logo_asset_id: B, asset_ids: [A, C] }).asset_ids).toEqual([A, B, C]);
    expect(consentInputFor({ id: M, source: { kind: 'photos', asset_ids: [A, B] } }).asset_ids).toEqual([A, B]);
  });
  it('a Reel source has no ids of its own: the Reel assets passed in count', () => {
    expect(consentInputFor({ id: M, source: { kind: 'reel', reel_render_id: A } }, [B, C]).asset_ids).toEqual([B, C]);
  });
  it('an empty set is unknown, never clear', () => {
    const empty = consentInputFor({ id: M, source: { kind: 'reel', reel_render_id: A }, asset_ids: [] });
    expect(empty.asset_ids).toEqual([]);
    expect(consentForInput(empty, 'clear')).toBe('unknown');
    expect(consentForInput(empty, 'blocked')).toBe('unknown');
  });
  it('a non-empty set keeps the checker answer', () => {
    const one = consentInputFor({ id: M, source: { kind: 'photo', asset_id: A } });
    expect(consentForInput(one, 'clear')).toBe('clear');
    expect(consentForInput(one, 'blocked')).toBe('blocked');
  });
});
