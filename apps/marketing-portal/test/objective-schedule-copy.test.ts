import { readFileSync } from 'fs';
import { join } from 'path';
import { PUBLISH_COPY } from '../lib/glossary';

const src = (f: string) => readFileSync(join(__dirname, '../components/objective', f), 'utf8');
const sched = src('ItemSchedule.tsx');
const now = src('ItemPostNow.tsx');

describe('schedule screen copy and buttons', () => {
  it('uses plain words: no shouting LIVE or "dry run" in any label', () => {
    for (const [k, v] of Object.entries(PUBLISH_COPY)) {
      if (k === 'switchBody') continue; // the typed word LIVE is the confirm step
      expect(v).not.toMatch(/LIVE|dry run/i);
      expect(v).not.toMatch(/consent/i);
    }
    expect(PUBLISH_COPY.postNowReal).toBe('Post for real now…');
    expect(PUBLISH_COPY.switchToReal).toBe('Post for real instead…');
  });
  it('has no primary button outside the schedule form (the sticky bar is the one primary)', () => {
    expect(now).not.toMatch(/variant=\{dryRun \? 'primary'/);
    expect(now).not.toMatch(/\bprimary\b[,}]/);
    expect(sched.match(/className=\{shown\.length \? secondary : primary\}/g)).toBeNull();
    expect(sched).toContain("<BusyButton type=\"submit\"");
  });
  it('does not use the shared ModeSwitch (old LIVE wording) and shows one practice line', () => {
    expect(sched).not.toContain('ModeSwitch');
    expect(now).not.toContain('ModeSwitch');
    expect(sched).toContain('RealPostSwitch');
    expect(now).toContain('RealPostSwitch');
    expect(now).not.toMatch(/ModeChip mode=\{dryRun/);
  });
  it('hides the buttons that cannot be used and shows the reason once per box', () => {
    expect(sched).toMatch(/!editing && !locked/);
    expect(now).toMatch(/\{!locked && \(\s*<div( ref=\{postBox\})?>/);
  });
  it('practice stays the default and the real post keeps its own confirm', () => {
    expect(now).toContain('useState(DEFAULT_DRY_RUN)');
    expect(now).toContain('setConfirming(true)');
    expect(sched).toContain('setConfirming(true)');
    expect(sched).toContain('REAL_POST_WARNING');
    expect(now).toContain('REAL_POST_WARNING');
  });
  it('error text says nothing was posted', () => {
    expect(PUBLISH_COPY.scheduleFail).toMatch(/Nothing was posted/);
    expect(PUBLISH_COPY.postFail).toMatch(/Nothing was posted/);
  });
});
