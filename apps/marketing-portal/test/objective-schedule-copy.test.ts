import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { PUBLISH_COPY } from '../lib/glossary';

const root = join(__dirname, '..');
const read = (f: string) => readFileSync(join(root, f), 'utf8');
const sched = read('components/objective/ItemSchedule.tsx');
const now = read('components/objective/ItemPostNow.tsx');
const confirm = read('components/objective/ConfirmPost.tsx');

/** Every file an Objective, Today, Calendar or Reel-post screen is made of, plus the words they read. */
const dir = (d: string) => readdirSync(join(root, d)).filter((f) => /\.tsx?$/.test(f)).map((f) => `${d}/${f}`);
const SCREENS = [...dir('components/objective'), ...dir('components/today'), ...dir('components/calendar'), 'lib/glossary.ts', 'lib/today.ts', 'lib/schedule.ts', 'lib/objectives.ts', 'lib/objectiveFlow.ts', 'lib/bulkItems.ts', 'lib/calendar.ts', 'lib/post-screen.ts', 'lib/posts.ts', 'components/ReelDetail.tsx', 'components/PostLog.tsx', 'components/reel/ReelCard.tsx'];

describe('no practice mode on Objective screens', () => {
  it.each(SCREENS)('%s has no practice or dry-run wording and no typed-LIVE step', (f) => {
    const s = read(f);
    expect(s).not.toMatch(/practice/i);
    expect(s).not.toMatch(/dry run|dry-run/i);
    expect(s).not.toMatch(/type LIVE|Type LIVE|Post for real|=== 'LIVE'/);
    expect(s).not.toMatch(/MODE_LABEL|modeOf|ModeChip|DEFAULT_DRY_RUN|RealPostSwitch/);
    expect(s).not.toMatch(/consent is not checked/i);
  });
  it('the copy table has no mode words', () => {
    for (const v of Object.values(PUBLISH_COPY)) expect(v).not.toMatch(/practice|LIVE|dry run|consent/i);
  });
});

describe('every real post asks once, in one dialog', () => {
  it('Post now and Schedule use the shared confirm and send the real value', () => {
    expect(now).toContain('<ConfirmPost');
    expect(sched).toContain('<ConfirmPost');
    expect(now).toContain('api.postNow(item.objective_id, item.id, false)');
    expect(sched).toContain('api.setSchedule(item.objective_id, item.id, t, false)');
    expect(now).toContain('setConfirming(true)');
    expect(sched).toContain('setConfirming(true)');
  });
  it('the dialog has Cancel and Post, no text box, closes on Escape, and locks while sending', () => {
    expect(confirm).not.toContain('<input');
    expect(confirm).toContain('Cancel');
    expect(confirm).toContain("e.key === 'Escape'");
    expect(confirm).toContain('disabled={busy}');
    expect(confirm).toContain('busy={busy}');
    expect(confirm).toContain('autoFocus');
    expect(confirm).toContain("What: ");
    expect(confirm).toContain("When: ");
  });
  it('focus returns to the opener, and a second send is ignored while busy', () => {
    expect(now).toContain('opener()?.focus()');
    expect(now).toContain('if (busy) return;');
    expect(sched).toContain('confirmOpener.current?.focus()');
  });
  it('the buttons are 44 px: they come from the shared button styles', () => {
    expect(read('components/ui.tsx')).toContain("const base = 'min-h-11");
  });
  it('error text says nothing was posted', () => {
    expect(PUBLISH_COPY.scheduleFail).toMatch(/Nothing was posted/);
    expect(PUBLISH_COPY.postFail).toMatch(/Nothing was posted/);
  });
  it('no objective screen sends dry_run true to post, except Drop, which cancels at once', () => {
    for (const f of dir('components/objective')) expect(read(f)).not.toMatch(/(postNow|setSchedule)\([^)]*, true\)/);
    expect(read('components/today/QuickActions.tsx').match(/setSchedule\([^)]*, true\)/g)).toHaveLength(1);
  });
});
