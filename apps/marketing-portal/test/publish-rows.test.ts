import { readFileSync } from 'fs';
import { join } from 'path';
import { postNowLine } from '../lib/schedule';

const src = (f: string) => readFileSync(join(__dirname, `../components/objective/${f}`), 'utf8');

describe('Post now sentence', () => {
  it('says Posting while a row is firing, never "done"', () => {
    expect(postNowLine(true, [{ state: 'firing' }, { state: 'scheduled' }])).toMatch(/^Posting/);
    expect(postNowLine(true, [{ state: 'firing' }])).not.toMatch(/done/);
    expect(postNowLine(false, [{ state: 'firing' }])).toMatch(/^Posting/);
  });
  it('says done only when no row is firing', () => {
    expect(postNowLine(true, [{ state: 'done' }])).toBe('Practice run done. Nothing was posted.');
    expect(postNowLine(true, [])).toBe('Practice run done. Nothing was posted.');
    expect(postNowLine(false, [{ state: 'done' }])).toMatch(/^Sent/);
  });
});

describe('one owner of the schedule rows', () => {
  it('ItemView loads and polls; Schedule and Post now do not', () => {
    for (const f of ['ItemSchedule.tsx', 'ItemPostNow.tsx']) {
      const s = src(f);
      expect(s).not.toContain('api.schedule(');
      expect(s).not.toContain('setInterval');
      expect(s).not.toContain('useFiringPoll');
    }
    expect(src('ItemView.tsx').match(/setInterval/g)).toHaveLength(1);
  });
  it('the channel rows render in Schedule only, one spinner per channel', () => {
    expect(src('ItemPostNow.tsx')).not.toContain('<ChannelRows');
    expect(src('ItemSchedule.tsx').match(/<ChannelRows/g)).toHaveLength(1);
    expect(src('ItemSchedule.tsx').match(/<Dots \/>/g)?.length).toBeGreaterThanOrEqual(1);
    expect(src('ItemView.tsx')).not.toMatch(/stage\.key === 'posting'\) && <span/);
  });
  it('practice stays the default and a real post still asks', () => {
    expect(src('ItemPostNow.tsx')).toContain('useState(DEFAULT_DRY_RUN)');
    expect(src('ItemPostNow.tsx')).toContain('setConfirming(true)');
    expect(src('ItemSchedule.tsx')).toContain('setConfirming(true)');
  });
});

describe('Remove photo has Undo', () => {
  const v = src('ItemView.tsx');
  it('uses the same 8 s as Remove Reel and puts the photo back with addPhoto', () => {
    expect(v).toContain('UNDO_MS');
    expect(v).toMatch(/api\.addPhoto\(objective\.id, item\.id, photoUndo\.variant\)/);
    expect(v).toContain("offerPhotoUndo(photo)");
  });
  it('shows a spinner label and scrolls the note into view', () => {
    expect(v).toContain('busyLabel="Undoing…"');
    expect(v).toContain('useReveal(photoNoteRef, photoUndo?.at)');
  });
});
