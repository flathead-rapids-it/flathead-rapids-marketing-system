import { musicFromSearch } from '../lib/music-url';

describe('music search kept in the address', () => {
  it('reads the search and the chips', () => {
    expect(musicFromSearch('?step=music&q=summer&mood=hype&band=fast')).toEqual({ q: 'summer', filter: { mood: 'hype', band: 'fast' } });
  });
  it('ignores values it does not know, and an empty address', () => {
    expect(musicFromSearch('?mood=sad&band=huge')).toEqual({ q: '', filter: { mood: null, band: null } });
    expect(musicFromSearch('')).toEqual({ q: '', filter: { mood: null, band: null } });
  });
});
