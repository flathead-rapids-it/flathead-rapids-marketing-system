import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');
const bar = src('components/objective/BulkBar.tsx');
const tab = src('components/objective/ItemsTab.tsx');

describe('bulk bar on a phone (F2)', () => {
  it('shows the count and Done selecting in the first row, so the way out is never clipped', () => {
    expect(bar).toContain('Done<span className="max-md:sr-only"> selecting</span>');
    expect(bar).toContain('order-4 min-h-11');
  });
  it('is one compact row: rare actions sit under More on a phone and join the row on desktop', () => {
    expect(bar).toContain('aria-expanded={more}');
    expect(bar).toContain('md:contents');
    expect(bar).toContain('max-md:mb-px');
    expect(bar).not.toContain('grid-cols-2');
    expect(bar).not.toContain('overflow-x-auto');
  });
  it('gives each select checkbox a 44 px tap target and keeps the 24 px look', () => {
    expect(tab).toContain('<label className="flex size-11 shrink-0 items-center justify-center"><input type="checkbox"');
    expect(tab).toContain('className="size-6" /></label>');
  });
  it('rests on the tab bar, is capped in height and keeps the safe-area inset on desktop', () => {
    expect(bar).toContain('bottom-[var(--bar-bottom,var(--tabbar-h))]');
    expect(bar).toContain('max-h-[50dvh]');
    expect(bar).toContain('env(safe-area-inset-bottom)');
  });
  it('has Select all on this page, a count, and Undo on Delete', () => {
    expect(bar).toContain('Select all on this page');
    expect(bar).toContain('selected (');
    expect(bar).toContain("label: 'Undo'");
  });
  it('shows a spinner on the slow actions and scrolls the opened panel into view', () => {
    expect(bar.match(/<BusyButton/g)).toHaveLength(3);
    expect(bar).toContain('useReveal(panelRef, panel)');
  });
  it('moves real times after one confirm, and never turns a test-run row real', () => {
    expect(bar).toContain("api.setSchedule(objective.id, id, plan.times, false)");
    expect(bar).toContain('<ConfirmPost');
    expect(bar).toContain('test run: open the post to schedule it');
    expect(bar.toLowerCase()).not.toContain('consent');
  });
  it('uses one set of words', () => {
    for (const old of ['Pick', 'picked', '>Submit all<', 'Move dates', 'Stage']) expect(bar).not.toContain(old);
    for (const old of ['Pick posts', 'Stop picking', 'Pick all drafts']) expect(tab).not.toContain(old);
    expect(tab).toContain('Select posts');
    expect(tab).toContain('Done selecting');
  });
});

describe('Posts-tab filters reset', () => {
  it('clears ?pq ?pf ?ps ?pn when the objective changes or the tab is left', () => {
    expect(tab).toMatch(/useEffect\(\(\) => \(\) => setParams\(\{ pq: null, pf: null, ps: null, pn: null \}\), \[objective\.id\]\)/);
  });
});
