import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHIP_CLASS, exactTime, fillPct, objectiveTone, objectiveWord, plainDate, rangeText } from '../lib/objectives';
import { STAGE_LABEL, type Stage } from '../lib/objectiveFlow';

const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

describe('one status word', () => {
  it('a running objective shows its stage word, never "Active" or "Stage:"', () => {
    for (const st of Object.keys(STAGE_LABEL) as Stage[]) {
      const w = objectiveWord('active', STAGE_LABEL[st]);
      expect(w).toBe(STAGE_LABEL[st]);
      expect(w).not.toMatch(/^Active$/);
    }
  });
  it('ended and archived say so', () => {
    expect(objectiveWord('ended', 'Done')).toBe('Ended');
    expect(objectiveWord('archived', 'Done')).toBe('Archived');
  });
  it('tones: green for Live, amber for paused, grey otherwise, never blue', () => {
    expect(objectiveTone('active', 'Live')).toBe('green');
    expect(objectiveTone('paused', 'Paused')).toBe('amber');
    expect(objectiveTone('draft', 'Draft')).toBe('grey');
    expect(objectiveTone('active', 'Planning')).toBe('grey');
    expect(Object.values(CHIP_CLASS).join(' ')).not.toMatch(/bg-brand|bg-blue|bg-sky/);
  });
  it('list, header and Next step box use the same chip and nothing else prints a stage', () => {
    const list = src('components/objective/Objectives.tsx');
    const detail = src('components/objective/ObjectiveDetail.tsx');
    const bar = src('components/objective/StageBar.tsx');
    expect(list).not.toMatch(/Stage: /);
    expect(list).toContain('<StatusChip');
    expect(detail).toContain('<StatusChip');
    expect(bar).not.toMatch(/STAGE_LABEL/);
    expect(bar).not.toMatch(/bg-brand px-2/);
  });
});

describe('progress bar', () => {
  it('0 of 3 is empty, 3 of 3 is full, nothing is NaN', () => {
    expect(fillPct(0, 3)).toBe(0);
    expect(fillPct(1, 3)).toBe(33);
    expect(fillPct(3, 3)).toBe(100);
    expect(fillPct(5, 3)).toBe(100);
    expect(fillPct(0, 0)).toBe(0);
  });
  it('is a drawn bar with a visible track, not a bare <progress>', () => {
    const bar = src('components/objective/StageBar.tsx');
    expect(bar).not.toContain('<progress');
    expect(bar).toContain('role="progressbar"');
  });
});

describe('plain dates in Denver', () => {
  it('a date-only value never shifts a day', () => {
    expect(plainDate('2026-12-01')).toBe('Dec 1, 2026');
    expect(plainDate('2027-01-01')).toBe('Jan 1, 2027');
  });
  it('a moment is shown on its Denver day', () => {
    expect(plainDate('2026-12-14T03:30:00Z')).toBe('Dec 13, 2026');
  });
  it('exact time names the zone', () => {
    expect(exactTime('2026-12-13T13:36:00Z')).toBe('Dec 13, 2026, 6:36 AM Denver time');
    expect(exactTime('nope')).toBe('');
  });
  it('range text', () => {
    expect(rangeText('2026-12-01', null)).toBe('Starts Dec 1, 2026, no end date');
    expect(rangeText('2026-12-01', '2026-12-31')).toBe('Dec 1, 2026 to Dec 31, 2026');
  });
  it('the card drops the clipped created time and keeps it in a hover hint', () => {
    const list = src('components/objective/Objectives.tsx');
    expect(list).not.toContain('formatWhen');
    expect(list).toContain('title={`Created ${exactTime(o.created_at)}`}');
  });
});

describe('calm screens', () => {
  it('the detail panel has no focus outline (it is not a control)', () => {
    expect(src('components/objective/Objectives.tsx')).toMatch(/aria-label=\{creating \? 'New objective' : 'Objective'\}[^>]*focus:outline-none/);
  });
  it('loading shows skeletons, not loading text', () => {
    expect(src('components/objective/ObjectiveDetail.tsx')).toContain('<Skeleton');
    expect(src('components/objective/ObjectiveDetail.tsx')).not.toContain('Loading the objective…');
    expect(src('components/objective/StageBar.tsx')).not.toContain('Loading the next step');
    expect(src('components/objective/Objectives.tsx')).toContain('<Skeleton');
    const sk = src('components/Skeleton.tsx');
    expect(sk).toContain('motion-safe:animate-pulse');
    expect(sk).toContain('aria-busy');
  });
  it('error and not-found screens say what happened, offer a way back and a retry', () => {
    const nf = src('components/NotFound.tsx');
    expect(nf).toContain('onRetry');
    expect(nf).toContain('Try again');
    expect(nf).toContain('backLabel');
    const bar = src('components/objective/StageBar.tsx');
    expect(bar).toContain('<Alert>');
    expect(bar).toContain('Try again');
    expect(src('components/objective/ObjectiveDetail.tsx')).toContain('onRetry={retry}');
  });
  it('no consent text, and IDs stay visible', () => {
    for (const f of ['components/objective/Objectives.tsx', 'components/objective/ObjectiveDetail.tsx', 'components/NotFound.tsx', 'components/Skeleton.tsx']) expect(src(f)).not.toMatch(/consent/i);
    expect(src('components/objective/ObjectiveDetail.tsx')).toContain('label="Objective ID"');
    expect(src('components/NotFound.tsx')).toContain('<IdChip');
  });
  it('the Duplicate button only shows once the objective is loaded', () => {
    expect(src('components/objective/Objectives.tsx')).toMatch(/canWrite && source && <button/);
  });
});
