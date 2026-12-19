import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Slow clicks show a spinner on the button itself (BusyButton), not a bare disabled button. */
const read = (f: string) => readFileSync(join(__dirname, '..', 'components', f), 'utf8');

const MOVED: Array<[string, RegExp]> = [
  ['today/QuickActions.tsx', /busyLabel="Rescheduling…"[\s\S]*busyLabel="Running…"[\s\S]*busyLabel="Dropping…"/],
  ['FaceMerge.tsx', /busyLabel="Merging…"/],
  ['UploadSwitch.tsx', /busyLabel="Turning off…"/],
  ['CollectionPage.tsx', /busyLabel="Saving…"/],
  ['LibraryViews.tsx', /busyLabel="Saving…"/],
  ['AddToCollection.tsx', /busyLabel="Adding…"/],
  ['LibraryCollections.tsx', /busyLabel="Making…"/],
];

describe('busy buttons outside the Objective pages', () => {
  it.each(MOVED)('%s uses BusyButton with a busy label', (f, re) => {
    const src = read(f);
    expect(src).toContain('BusyButton');
    expect(src).toMatch(re);
  });
  it.each(MOVED.map(([f]) => f))('%s has no plain submit/save button that only goes disabled', (f) => {
    expect(read(f)).not.toMatch(/<button type="submit" disabled=\{busy/);
  });
  it('FaceMerge no longer swaps its label by hand', () => {
    expect(read('FaceMerge.tsx')).not.toMatch(/busy \? 'Merging…'/);
  });
});
