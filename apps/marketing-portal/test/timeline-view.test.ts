import { parseView } from '../lib/reel-draft';

describe('parseView', () => {
  it('reads clip, t and zoom', () => {
    expect(parseView('?step=timing&clip=3f2a-b1&t=4500&zoom=120.5')).toEqual({ clip: '3f2a-b1', t: 4500, zoom: 120.5, panel: null });
  });
  it('gives null for absent parts', () => {
    expect(parseView('')).toEqual({ clip: null, t: null, zoom: null, panel: null });
  });
  it('drops odd values instead of throwing', () => {
    expect(parseView('?clip=a b<script>&t=-5&zoom=99999')).toEqual({ clip: null, t: null, zoom: null, panel: null });
    expect(parseView('?t=abc&zoom=NaN&clip=' + 'x'.repeat(65))).toEqual({ clip: null, t: null, zoom: null, panel: null });
  });
  it('keeps the limits inclusive', () => {
    expect(parseView('?t=0&zoom=20')).toMatchObject({ t: 0, zoom: 20 });
    expect(parseView('?zoom=3000')).toMatchObject({ zoom: 3000 });
  });
});
