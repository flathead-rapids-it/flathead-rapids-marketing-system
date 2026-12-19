import { readFileSync } from 'fs';
import { join } from 'path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DENSITIES } from '../lib/density';
import { moveItem } from '../lib/picked-photos';
import { REEL_GRID, defaultPane, flowRank, mediaReason, nextOnMedia, parsePane, prepareAction, reachablePane } from '../lib/reel-pick-flow';
import ReelPickedStrip from '../components/ReelPickedStrip';
import ReelPickHow from '../components/ReelPickHow';

const read = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

describe('photo step screens', () => {
  it('reads only known screens from ?pick=', () => {
    expect(parsePane('review')).toBe('review');
    expect(parsePane('REVIEW')).toBeNull();
    expect(parsePane(null)).toBeNull();
  });
  it('Review needs a photo; the other screens always open', () => {
    expect(reachablePane('review', 0)).toBe('how');
    expect(reachablePane('review', 3)).toBe('review');
    expect(reachablePane('auto', 0)).toBe('auto');
    expect(reachablePane('manual', 0)).toBe('manual');
  });
  it('a reload with photos lands on Review, without photos on the question', () => {
    expect(defaultPane(5)).toBe('review');
    expect(defaultPane(0)).toBe('how');
  });
  it('Back and Forward ordering: later screens rank higher, later steps higher still', () => {
    expect(flowRank('media', 'how')).toBeLessThan(flowRank('media', 'manual'));
    expect(flowRank('media', 'auto')).toBe(flowRank('media', 'manual'));
    expect(flowRank('media', 'manual')).toBeLessThan(flowRank('media', 'review'));
    expect(flowRank('media', 'review')).toBeLessThan(flowRank('timing', null));
    expect(flowRank('music', null)).toBeLessThan(flowRank('media', 'how'));
  });
  it('Next names what comes next and is off with nothing to go on with', () => {
    expect(nextOnMedia('how', 0, 3)).toEqual({ label: 'Choose a way above', action: 'none' });
    expect(nextOnMedia('manual', 4, 3)).toEqual({ label: 'Review 4 photos', action: 'review' });
    expect(nextOnMedia('manual', 1, 3).label).toBe('Review 1 photo');
    expect(nextOnMedia('review', 2, 3).action).toBe('none');
    expect(nextOnMedia('review', 3, 3)).toEqual({ label: 'Next: timing', action: 'prepare' });
  });
  it('every disabled Next has a reason', () => {
    expect(mediaReason('how', 0, 3)).toMatch(/how to pick/);
    expect(mediaReason('auto', 0, 3)).toMatch(/Suggest photos/);
    expect(mediaReason('manual', 0, 3)).toMatch(/Tap photos/);
    expect(mediaReason('review', 2, 3)).toMatch(/at least 3/);
    expect(mediaReason('review', 3, 3)).toBeNull();
    expect(mediaReason('manual', 2, 3)).toBeNull();
  });
});

describe('thumbnail size classes', () => {
  it('phone tiles are three across (not two) in Comfortable and Compact, and never fewer than the old 2 / 3 / 4', () => {
    expect(REEL_GRID.comfortable).toMatch(/^grid-cols-3 /);
    expect(REEL_GRID.compact).toMatch(/^grid-cols-3 /);
    expect(REEL_GRID.large).toMatch(/^grid-cols-2 /);
  });
  it('each step up in density has at least as many columns at the large widths', () => {
    const cols = (d: (typeof DENSITIES)[number], bp: string) => Number(new RegExp(`${bp}:grid-cols-(\\d+)`).exec(REEL_GRID[d])?.[1]);
    for (const bp of ['sm', 'lg', 'xl']) {
      expect(cols('comfortable', bp)).toBeGreaterThanOrEqual(cols('large', bp));
      expect(cols('compact', bp)).toBeGreaterThanOrEqual(cols('comfortable', bp));
    }
  });
  it('the old 4-column cap with 3:4 tiles is gone from the Library picker and the suggested set', () => {
    expect(read('components/ReelMediaPicker.tsx')).not.toContain('lg:grid-cols-4"');
    expect(read('components/ReelSuggest.tsx')).not.toContain('sm:grid-cols-3 lg:grid-cols-4"');
    expect(read('components/ReelMediaPicker.tsx')).toContain('REEL_GRID[density]');
    expect(read('components/ReelSuggest.tsx')).toContain('REEL_GRID[density]');
  });
  it('the Review grid follows the same size choice as the Library, three across on a phone by default', () => {
    expect(read('components/ReelPickedStrip.tsx')).toContain('REEL_GRID[density]');
    expect(REEL_GRID.comfortable).toMatch(/^grid-cols-3 /);
  });
  it('a reorder on Review after a visit to Timing is not ignored (F1)', () => {
    expect(prepareAction(['a', 'b', 'c'], ['a', 'b', 'c'])).toBe('keep');
    expect(prepareAction(['a', 'b', 'c'], ['b', 'a', 'c'])).toBe('reorder');
    expect(prepareAction(['a', 'b', 'c'], ['a', 'b'])).toBe('rebuild');
    expect(prepareAction(['a', 'b', 'c'], ['a', 'b', 'd'])).toBe('rebuild');
  });
  it('Next is ignored for 400 ms after a step change, and the last removal returns to How (F7, F8)', () => {
    const b = read('components/ReelBuilder.tsx');
    expect(b).toContain('lastMove.current < 400');
    expect(b).toContain("goPane('how', 'replace')");
  });
});

describe('Review screen', () => {
  const a = (id: string) => ({ id, original_name: `${id}.jpg`, title: null, mime_type: 'image/jpeg' }) as never;
  it('has Earlier, Later and Remove on each photo, Add more and Pick for me again on top', () => {
    const html = renderToStaticMarkup(createElement(ReelPickedStrip, { selected: [a('p1'), a('p2'), a('p3')], onChange: () => {}, onAddMore: () => {}, onPickAgain: () => {} }));
    expect(html).toContain('Move p2.jpg earlier');
    expect(html).toContain('Move p2.jpg later');
    expect(html).toContain('Remove p2.jpg');
    expect(html).toContain('Add more');
    expect(html).toContain('Pick for me again');
  });
  it('shows Undo only when a suggested set replaced hand picks', () => {
    const base = { selected: [a('p1')], onChange: () => {} };
    expect(renderToStaticMarkup(createElement(ReelPickedStrip, base))).not.toContain('Undo');
    expect(renderToStaticMarkup(createElement(ReelPickedStrip, { ...base, replaced: 4, onUndo: () => {} }))).toContain('replaced the 4 photos');
  });
  it('reorders by one place and keeps the list when it cannot move', () => {
    expect(moveItem(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
  });
});

describe('How screen', () => {
  it('offers Pick for me and I will choose, and a way back to the picks', () => {
    const html = renderToStaticMarkup(createElement(ReelPickHow, { kind: 'slideshow', onKind: () => {}, picked: 5, onAuto: () => {}, onManual: () => {}, onReview: () => {} }));
    expect(html).toContain('Pick for me');
    expect(html).toContain('choose');
    expect(html).toContain('You already have 5 photos');
  });
  it('for a video shows only the choice of kind', () => {
    const html = renderToStaticMarkup(createElement(ReelPickHow, { kind: 'video', onKind: () => {}, picked: 0, onAuto: () => {}, onManual: () => {}, onReview: () => {} }));
    expect(html).not.toContain('Pick for me');
  });
});

describe('wiring in the maker', () => {
  const src = read('components/ReelBuilder.tsx');
  it('keeps the screen in the address and reads it on Back, Forward and a draft reload', () => {
    expect(src).toContain('setParams({ step: s, pick: p, ...(changed ? { panel: null, overlay: null } : {}) }, mode)');
    expect(src).toContain("readParam(window.location.search, 'pick')");
    expect(src).toContain('defaultPane(d.pickedPhotos.length)');
  });
  it('a suggested set goes to Review, and the suggest box is not shown with the Library grid', () => {
    expect(src).toContain("goPane('review')");
    expect(src).not.toMatch(/<ReelSuggest[^\n]*\n[^\n]*<ReelMediaPicker/);
  });
});
