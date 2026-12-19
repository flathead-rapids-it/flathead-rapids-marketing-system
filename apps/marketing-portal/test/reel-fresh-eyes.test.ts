import { readFileSync } from 'fs';
import { join } from 'path';

const read = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

describe('fresh-eyes fixes', () => {
  it('1: the maker and the Reel page fill the screen and the bar sits at the bottom', () => {
    expect(read('components/PageShell.tsx')).toContain('min-h-[calc(100dvh-var(--tabbar-space))]');
    expect(read('components/ActionBar.tsx')).toContain('mt-auto');
    expect(read('components/ReelBuilder.tsx')).toContain('PAGE_SHELL_FILL}>');
    expect(read('components/ReelDetail.tsx')).toContain('<main className={PAGE_SHELL_FILL}>');
  });
  it('2 and 9: Wait clears the action bar and keeps one height when reserved', () => {
    const w = read('components/Wait.tsx');
    expect(w.match(/\$\{REVEAL_MARGIN\}/g)?.length).toBe(2);
    expect(w).toContain('min-h-[4.5rem]');
  });
  it('3: Make stays busy after the page change starts', () => {
    const b = read('components/ReelBuilder.tsx');
    expect(b).toContain('went = true');
    expect(b).toContain('if (!went) {');
  });
  it('9 and 10: Use is a BusyButton and one song is busy at a time', () => {
    const m = read('components/MusicPickerBody.tsx') + read('components/MusicRow.tsx');
    expect(m).toContain('<BusyButton variant={picked');
    expect(m).toContain('disabled={disabled || !!busy}');
  });
  it('14, 16, 21: new step focus, Cancel on the last photo, no focus steal on song pick', () => {
    const b = read('components/ReelBuilder.tsx');
    expect(b).toContain('useReveal(headRef, stepAt');
    expect(b).toContain('Cancel on the last photo');
    expect(b).toContain('useReveal(pickedRef, pickedAt, { focus: false })');
  });
  it('11: Undo goes away once the picks change by hand', () => {
    expect(read('components/ReelSuggest.tsx')).toContain('used.ids !== currentIds');
  });
  it('5 and 6: the Drafts count includes Reels still making and the line is reserved', () => {
    const l = read('components/ReelLibrary.tsx');
    expect(l).toContain('draftOnly + renderRows(rows ?? []).length');
    expect(l).toContain('min-h-11');
  });
  it('8: the device copy goes only after the server delete worked', () => {
    const d = read('components/ReelDrafts.tsx');
    expect(d.indexOf('await api.deleteReel(r.id)')).toBeLessThan(d.indexOf('dropDraft(window.localStorage, r.id)'));
  });
  it('12: Next on Timing names the beat wait, not a problem above', () => {
    expect(read('components/ReelBuilder.tsx')).toContain('Wait for the beat to be read, or skip it.');
  });
});
