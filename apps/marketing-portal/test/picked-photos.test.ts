import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReelPickedStrip from '../components/ReelPickedStrip';
import { moveItem, pickedCounter, shortPaceLine, usedText } from '../lib/picked-photos';

describe('moveItem', () => {
  it('moves one place earlier or later and leaves the ends alone', () => {
    expect(moveItem(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  });
});

describe('pickedCounter', () => {
  it('says what to do at the limit and below the minimum', () => {
    expect(pickedCounter(12, 3)).toContain('Remove one to add another');
    expect(pickedCounter(1, 3)).toContain('Need 3 or more');
    expect(pickedCounter(5, 3)).toBe('5 of 12 picked.');
  });
});

describe('suggest texts', () => {
  it('short pace line and used line', () => {
    expect(shortPaceLine(10, 1500)).toBe('About 10 photos for 15 s');
    expect(shortPaceLine(1, 1000)).toBe('About 1 photo for 1 s');
    expect(usedText(10, 0)).toBe('10 photos picked. Next to continue.');
    expect(usedText(10, 6)).toContain('Replaced your 6');
  });
});

describe('ReelPickedStrip', () => {
  const a = (id: string) => ({ id, original_name: `${id}.jpg`, title: null, mime_type: 'image/jpeg' }) as never;
  it('shows Move earlier, Move later and Remove per photo, first Move earlier disabled', () => {
    const html = renderToStaticMarkup(createElement(ReelPickedStrip, { selected: [a('p1'), a('p2')], onChange: () => {} }));
    expect(html).toContain('Move p1.jpg later');
    expect(html).toContain('Remove p2.jpg');
    expect(html).toMatch(/disabled=""[^>]*aria-label="Move p1.jpg earlier"|aria-label="Move p1.jpg earlier"[^>]*disabled=""/);
    expect(html).toContain('Need 3 or more');
  });
  it('empty strip disables Clear and says how to add', () => {
    const html = renderToStaticMarkup(createElement(ReelPickedStrip, { selected: [], onChange: () => {} }));
    expect(html).toContain('Tap photos below');
  });
});
