import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'fs';
import { join } from 'path';
import PickerSheet, { PickerSkeleton } from '../components/PickerSheet';

describe('PickerSheet', () => {
  const html = renderToStaticMarkup(
    createElement(PickerSheet as any, { title: 'Choose a Reel', onClose: () => undefined, search: createElement('input', { 'aria-label': 's' }), chips: createElement('p', null, 'chips'), bar: createElement('button', null, 'Use') }, createElement('p', null, 'grid'))
  );
  it('is a labelled modal with header, top block, scrolling body and bottom bar in order', () => {
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toMatch(/aria-labelledby="[^"]+"/);
    const at = (k: string) => html.indexOf(k);
    expect(at('Choose a Reel')).toBeLessThan(at('data-pick-top'));
    expect(at('data-pick-top')).toBeLessThan(at('data-pick-body'));
    expect(at('data-pick-body')).toBeLessThan(at('data-pick-bar'));
  });
  it('keeps the bar clear of the phone home bar', () => {
    expect(html).toContain('safe-area-inset-bottom');
  });
  it('skeleton is hidden from screen readers', () => {
    expect(renderToStaticMarkup(createElement(PickerSkeleton, { grid: 'g', count: 3 }))).toContain('aria-hidden="true"');
  });
  it('closes on Escape and traps Tab (source check; the browser run is in the PR)', () => {
    const src = readFileSync(join(__dirname, '../components/PickerSheet.tsx'), 'utf8');
    expect(src).toContain("e.key === 'Escape'");
    expect(src).toContain("e.key !== 'Tab'");
  });
});
