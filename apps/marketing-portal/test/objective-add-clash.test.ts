import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stepBarMode } from '../lib/objectiveFlow';
import { addBackupId, isPickingMedia, pickValueOf } from '../lib/objectiveItems';
import { readBackup, restorable, writeBackup } from '../lib/autosave';

const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

describe('next step box next to the add form and the post screen', () => {
  it('is hidden on a post screen, text only while adding, full otherwise', () => {
    expect(stepBarMode(null, 'i1')).toBe('hidden');
    expect(stepBarMode('reel', 'i1')).toBe('hidden');
    expect(stepBarMode('image', null)).toBe('text');
    expect(stepBarMode('reel', null)).toBe('text');
    expect(stepBarMode(null, null)).toBe('full');
  });
  it('StageBar reads ?add and ?item and draws the button only in full mode', () => {
    const s = src('components/objective/StageBar.tsx');
    expect(s).toContain("useQueryParam('add')");
    expect(s).toContain("useQueryParam('item')");
    expect(s).toContain("mode === 'hidden'");
    expect(s).toContain("b && mode === 'full'");
  });
  it('the add form is keyed by kind so a kind change starts a fresh form', () => {
    expect(src('components/objective/ItemsTab.tsx')).toContain('<AddItem key={add}');
  });
});

describe('?pick= on the add form', () => {
  it('uses reel and photo like the post screen, and still accepts the old image', () => {
    expect(pickValueOf('reel')).toBe('reel');
    expect(pickValueOf('image')).toBe('photo');
    expect(isPickingMedia('photo', 'image')).toBe(true);
    expect(isPickingMedia('image', 'image')).toBe(true);
    expect(isPickingMedia('reel', 'reel')).toBe(true);
    expect(isPickingMedia('photo', 'reel')).toBe(false);
    expect(isPickingMedia('reel', 'image')).toBe(false);
    expect(isPickingMedia(null, 'image')).toBe(false);
  });
  it('the form sets the new value', () => {
    expect(src('components/objective/AddItem.tsx')).toContain('setPick(pickValueOf(kind))');
  });
});

describe('add form keeps typed text', () => {
  const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
  it('a backup under the objective id is read back', () => {
    const st = store();
    writeBackup(st, addBackupId('o1'), { caption: 'Camp is open', channels: ['facebook'], link: '' });
    expect(readBackup(st, addBackupId('o1'))?.caption).toBe('Camp is open');
    expect(readBackup(st, addBackupId('o2'))).toBeNull();
    expect(restorable(readBackup(st, addBackupId('o1')), { caption: '', channels: [], link: '' })).not.toBeNull();
  });
  it('AddItem writes the backup on close with text, clears it after an add, and offers it back', () => {
    const s = src('components/objective/AddItem.tsx');
    expect(s).toContain('writeBackup(localStorage, backupId');
    expect(s).toContain('clearBackup(localStorage, backupId)');
    expect(s).toContain('readBackup(localStorage, backupId)');
    expect(s).toContain('Put it back');
    expect(s).toContain('Discard it');
  });
});

describe('objective list pill', () => {
  it('uses the same one status word as the header (no "Stage:" prefix, no second word)', () => {
    expect(src('components/objective/Objectives.tsx')).toContain('<StatusChip status={o.status}');
  });
});
