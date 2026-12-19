import { readFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_DRY_RUN } from '../lib/campaigns';
import {
  alsoThatDay, busyTimes, calendarWindow, canRetry, dayBounds, denverDay, failureText, nextFreeSlot, partialLine, pickTime, rowLinks, sameReelRows, shouldPoll, tomorrowNine, type CalendarRow,
  checkSchedule, defaultInput, formatDenver, fromDenverInput, toDenverInput, canChange, canCancel, sameTimes, activeRows, type ScheduleRow,
} from '../lib/schedule';
import { createApi } from '../lib/api';

// 2026-12-01 18:00 UTC is 11:00 in Denver (MST, UTC-7).
const NOW = Date.UTC(2026, 11, 1, 18, 0);

describe('Denver times', () => {
  it('converts winter time (UTC-7) both ways', () => {
    expect(fromDenverInput('2026-12-05T10:00')).toBe(Date.UTC(2026, 11, 5, 17, 0));
    expect(toDenverInput(Date.UTC(2026, 11, 5, 17, 0))).toBe('2026-12-05T10:00');
  });
  it('converts summer time (UTC-6)', () => {
    expect(fromDenverInput('2026-07-04T10:00')).toBe(Date.UTC(2026, 6, 4, 16, 0));
  });
  it('refuses the hour that does not exist when clocks go forward (2027-03-14 02:30)', () => {
    expect(fromDenverInput('2027-03-14T02:30')).toBeNull();
    expect(fromDenverInput('2027-03-14T03:30')).not.toBeNull();
  });
  it('refuses junk', () => {
    expect(fromDenverInput('')).toBeNull();
    expect(fromDenverInput('tomorrow')).toBeNull();
  });
  it('formats for people, with the zone', () => {
    expect(formatDenver('2026-12-05T17:00:00Z')).toBe('Sat, Dec 5, 10:00 AM MST');
  });
  it('starts the box at least an hour ahead, on the hour', () => {
    expect(defaultInput(NOW)).toBe('2026-12-01T12:00');
    expect(defaultInput(NOW + 60_000)).toBe('2026-12-01T13:00');
  });
});

describe('checkSchedule', () => {
  const both = ['facebook', 'instagram'] as const;
  const base = { channels: [...both], same: true, shared: '2026-12-05T10:00', perChannel: {} };

  it('gives both channels the same UTC time when "same time" is on', () => {
    expect(checkSchedule(base, NOW)).toEqual({ ok: true, times: { facebook: '2026-12-05T17:00:00.000Z', instagram: '2026-12-05T17:00:00.000Z' } });
  });
  it('uses each channel\'s own time when "same time" is off, and ignores the shared box', () => {
    const r = checkSchedule({ ...base, same: false, shared: '', perChannel: { facebook: '2026-12-05T10:00', instagram: '2026-12-05T12:30' } }, NOW);
    expect(r).toEqual({ ok: true, times: { facebook: '2026-12-05T17:00:00.000Z', instagram: '2026-12-05T19:30:00.000Z' } });
  });
  it('needs every channel set when separate', () => {
    const r = checkSchedule({ ...base, same: false, perChannel: { facebook: '2026-12-05T10:00' } }, NOW);
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toContain('Instagram');
  });
  it('needs 5 minutes of lead', () => {
    expect(checkSchedule({ ...base, shared: '2026-12-01T11:04' }, NOW)).toMatchObject({ ok: false });
    expect(checkSchedule({ ...base, shared: '2026-12-01T11:05' }, NOW)).toMatchObject({ ok: true });
  });
  it('refuses an empty or nonexistent time and a campaign with no channel', () => {
    expect(checkSchedule({ ...base, shared: '' }, NOW)).toMatchObject({ ok: false });
    expect(checkSchedule({ ...base, shared: '2027-03-14T02:30' }, NOW)).toMatchObject({ ok: false });
    expect(checkSchedule({ ...base, channels: [] }, NOW)).toMatchObject({ ok: false });
  });
  it('works for a campaign with one channel', () => {
    expect(checkSchedule({ ...base, channels: ['instagram'] }, NOW)).toEqual({ ok: true, times: { instagram: '2026-12-05T17:00:00.000Z' } });
  });
});

describe('schedule rows', () => {
  const row = (channel: 'facebook' | 'instagram', state: ScheduleRow['state'], at = '2026-12-05T17:00:00Z'): ScheduleRow =>
    ({ campaign_id: 'c', channel, scheduled_at: at, state, dry_run: false });

  it('hides cancelled rows', () => {
    expect(activeRows([row('facebook', 'cancelled'), row('instagram', 'scheduled')])).toHaveLength(1);
  });
  it('can change or cancel while waiting or after a failure, not once done or posting', () => {
    expect(canChange([row('facebook', 'scheduled')])).toBe(true);
    expect(canChange([row('facebook', 'failed')])).toBe(true);
    expect(canChange([row('facebook', 'done'), row('instagram', 'done')])).toBe(false);
    expect(canChange([row('facebook', 'firing')])).toBe(false);
    expect(canChange([])).toBe(false);
  });
  it('cancels waiting or failed rows only, never an unknown one', () => {
    expect(canCancel([row('facebook', 'scheduled')])).toBe(true);
    expect(canCancel([row('facebook', 'failed')])).toBe(true);
    expect(canCancel([row('facebook', 'unknown')])).toBe(false);
    expect(canCancel([row('facebook', 'cancelled')])).toBe(false);
  });
  it('knows when the times differ', () => {
    expect(sameTimes([row('facebook', 'scheduled'), row('instagram', 'scheduled')])).toBe(true);
    expect(sameTimes([row('facebook', 'scheduled'), row('instagram', 'scheduled', '2026-12-05T19:00:00Z')])).toBe(false);
  });
});

describe('schedule API calls', () => {
  it('PUTs UTC times with the dry-run flag, and DELETEs one channel', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }) as unknown as typeof fetch;
    const api = createApi('https://api.example/', async () => 'tok', fake);
    await api.setSchedule('c1', { facebook: '2026-12-05T17:00:00.000Z' }, true);
    await api.cancelSchedule('c1', 'facebook');
    await api.cancelSchedule('c1');
    expect(calls[0].url).toBe('https://api.example/campaigns/v1/campaigns/c1/schedule');
    expect(calls[0].init.method).toBe('PUT');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ times: { facebook: '2026-12-05T17:00:00.000Z' }, dry_run: true });
    expect(calls[1].url).toContain('/schedule?channel=facebook');
    expect(calls[1].init.method).toBe('DELETE');
    expect(calls[2].url.endsWith('/schedule')).toBe(true);
  });
});

describe('quick picks in Denver time', () => {
  it('Tomorrow 9:00 is the next Denver calendar day, not the next UTC day', () => {
    // 2026-12-01 18:00 UTC is 11:00 in Denver; 2026-12-02 04:00 UTC is still Dec 1, 21:00 in Denver.
    expect(tomorrowNine(NOW)).toBe('2026-12-02T09:00');
    expect(tomorrowNine(Date.UTC(2026, 11, 2, 4, 0))).toBe('2026-12-02T09:00');
    expect(fromDenverInput(tomorrowNine(NOW))).toBe(Date.UTC(2026, 11, 2, 16, 0));
  });
  it('spring forward: Saturday night asks for Sunday 9:00 MDT (UTC-6)', () => {
    const sat = Date.UTC(2027, 2, 14, 3, 30); // Sat 2027-03-13 20:30 MST
    expect(tomorrowNine(sat)).toBe('2027-03-14T09:00');
    expect(fromDenverInput('2027-03-14T09:00')).toBe(Date.UTC(2027, 2, 14, 15, 0));
  });
  it('fall back: Saturday night asks for Sunday 9:00 MST (UTC-7)', () => {
    const sat = Date.UTC(2026, 10, 1, 3, 30); // Sat 2026-10-31 21:30 MDT
    expect(tomorrowNine(sat)).toBe('2026-11-01T09:00');
    expect(fromDenverInput('2026-11-01T09:00')).toBe(Date.UTC(2026, 10, 1, 16, 0));
  });
  it('a day is 23 hours long at spring forward and 25 at fall back', () => {
    const spring = dayBounds('2027-03-14')!;
    const fall = dayBounds('2026-11-01')!;
    expect((spring.to - spring.from) / 3_600_000).toBe(23);
    expect((fall.to - fall.from) / 3_600_000).toBe(25);
    expect(dayBounds('nope')).toBeNull();
  });
  it('Next free slot is the next whole hour, an hour or more away, in working hours', () => {
    expect(nextFreeSlot(NOW, [])).toBe('2026-12-01T12:00');
    expect(nextFreeSlot(NOW + 60_000, [])).toBe('2026-12-01T13:00');
  });
  it('Next free slot skips a busy hour and keeps one hour clear of it', () => {
    const busy = [fromDenverInput('2026-12-01T12:00')!];
    expect(nextFreeSlot(NOW, busy)).toBe('2026-12-01T13:00');
  });
  it('Next free slot waits for 8:00 at night, across the spring-forward night', () => {
    const sat = Date.UTC(2027, 2, 14, 3, 30); // Sat 20:30 MST
    const slot = nextFreeSlot(sat, [])!;
    expect(slot).toBe('2027-03-14T08:00');
    expect(fromDenverInput(slot)).toBe(Date.UTC(2027, 2, 14, 14, 0));
  });
  it('Next free slot never lands on the skipped hour or before 8:00 after fall back', () => {
    const slot = nextFreeSlot(Date.UTC(2026, 10, 1, 5, 0), [])!; // Sun 2026-11-01 ~23:00 MDT Sat
    expect(slot).toBe('2026-11-01T08:00');
  });
  it('is at least an hour away and gives up when 14 days are full', () => {
    const slot = fromDenverInput(nextFreeSlot(NOW, [])!)!;
    expect(slot - NOW).toBeGreaterThanOrEqual(3_600_000);
    const all = Array.from({ length: 14 * 24 }, (_, k) => Math.ceil((NOW + 3_600_000) / 3_600_000) * 3_600_000 + k * 3_600_000);
    expect(nextFreeSlot(NOW, all)).toBeNull();
  });
});

describe('picking a time never changes the mode', () => {
  it.each([true, false])('keeps dryRun=%s', (dryRun) => {
    const form = { dryRun, shared: '2026-12-05T10:00', per: {} };
    const next = pickTime(form, '2026-12-02T09:00', ['facebook', 'instagram']);
    expect(next.dryRun).toBe(dryRun);
    expect(next.shared).toBe('2026-12-02T09:00');
    expect(next.per).toEqual({ facebook: '2026-12-02T09:00', instagram: '2026-12-02T09:00' });
  });
  it('the form starts in practice and the quick picks cannot set a mode', () => {
    expect(DEFAULT_DRY_RUN).toBe(true);
    const src = readFileSync(join(__dirname, '../components/objective/ItemSchedule.tsx'), 'utf8');
    const quick = /function quick\(text: string\) \{[\s\S]*?\n  \}/.exec(src)![0];
    expect(quick).not.toMatch(/setDryRun/);
    const slot = /async function freeSlot\(\) \{[\s\S]*?\n  \}/.exec(src)![0];
    expect(slot).not.toMatch(/setDryRun/);
  });
  it('a real post always asks: Post now and Schedule and Retry each have their own confirm', () => {
    for (const f of ['ItemSchedule', 'ItemPostNow']) {
      const src = readFileSync(join(__dirname, `../components/objective/${f}.tsx`), 'utf8');
      expect(src).toContain('REAL_POST_WARNING');
    }
    const post = readFileSync(join(__dirname, '../components/objective/ItemPostNow.tsx'), 'utf8');
    expect(post).toContain('setConfirming(true)');
    expect(post).toContain('useState(DEFAULT_DRY_RUN)');
  });
});

describe('calendar list for a day', () => {
  const cr = (item_id: string, channel: 'facebook' | 'instagram', at: string, state: CalendarRow['state'] = 'scheduled'): CalendarRow =>
    ({ item_id, objective_id: 'o', objective_name: 'Spring', kind: 'reel', caption_start: null, channel, scheduled_at: at, state, dry_run: true });
  const rows = [
    cr('b', 'facebook', '2026-12-05T20:00:00Z'),
    cr('a', 'facebook', '2026-12-05T17:00:00Z'),
    cr('me', 'facebook', '2026-12-05T18:00:00Z'),
    cr('c', 'facebook', '2026-12-06T06:59:00Z'), // Dec 5 23:59 Denver: still Dec 5
    cr('d', 'facebook', '2026-12-05T21:00:00Z', 'failed'),
    cr('e', 'facebook', '2026-12-06T17:00:00Z'), // Dec 6
    cr('f', 'facebook', '2026-12-05T06:59:00Z'), // Dec 4 23:59 Denver
  ];
  it('lists other posts on that Denver day, earliest first, without this post or failed rows', () => {
    expect(alsoThatDay(rows, 'me', '2026-12-05T10:00').map((r) => r.item_id)).toEqual(['a', 'b', 'c']);
  });
  it('gives nothing for a junk time', () => {
    expect(alsoThatDay(rows, 'me', '')).toEqual([]);
  });
  it('feeds busy times and the same-Reel warning', () => {
    expect(busyTimes(rows, 'me')).toHaveLength(5);
    expect(sameReelRows(rows, 'me', ['b', 'zzz', 'me']).map((r) => r.item_id)).toEqual(['b']);
  });
  it('asks the planner for at most 60 days', () => {
    const w = calendarWindow(NOW);
    expect((Date.parse(w.to) - Date.parse(w.from)) / 86_400_000).toBe(60);
    expect(denverDay(NOW)).toBe('2026-12-01');
  });
});

describe('channel rows', () => {
  const r = (channel: 'facebook' | 'instagram', state: ScheduleRow['state'], extra: Partial<ScheduleRow> = {}): ScheduleRow =>
    ({ campaign_id: 'c', channel, scheduled_at: '2026-12-05T17:00:00Z', state, dry_run: false, ...extra });

  it('polls only while a Reel is firing, and stops when all rows settle', () => {
    expect(shouldPoll('reel', [r('facebook', 'firing')])).toBe(true);
    expect(shouldPoll('reel', [r('facebook', 'done'), r('instagram', 'firing')])).toBe(true);
    expect(shouldPoll('reel', [r('facebook', 'done'), r('instagram', 'done')])).toBe(false);
    expect(shouldPoll('reel', [r('facebook', 'failed')])).toBe(false);
    expect(shouldPoll('reel', [r('facebook', 'unknown')])).toBe(false);
    expect(shouldPoll('image', [r('facebook', 'firing')])).toBe(false);
    expect(shouldPoll('reel', [])).toBe(false);
  });
  it('shows Retry for a failed row only', () => {
    expect(canRetry(r('instagram', 'failed'))).toBe(true);
    for (const s of ['scheduled', 'firing', 'done', 'unknown', 'cancelled'] as const) expect(canRetry(r('instagram', s))).toBe(false);
  });
  it('says each channel on a partial failure, and nothing when they agree', () => {
    expect(partialLine([r('facebook', 'done'), r('instagram', 'failed')])).toBe('Facebook: posted. Instagram: failed.');
    expect(partialLine([r('facebook', 'done', { dry_run: true }), r('instagram', 'failed')])).toBe('Facebook: practice done. Instagram: failed.');
    expect(partialLine([r('facebook', 'done'), r('instagram', 'done')])).toBe('');
    expect(partialLine([r('facebook', 'failed')])).toBe('');
  });
  it('Instagram only and Facebook only rows stand alone', () => {
    expect(partialLine([r('instagram', 'scheduled')])).toBe('');
    expect(partialLine([r('facebook', 'cancelled'), r('instagram', 'done')])).toBe('');
  });
  it('always tells a failed row that nothing was posted', () => {
    expect(failureText({ result: null })).toBe('It did not go out. Nothing was posted.');
    expect(failureText({ result: { message: 'Token expired' } })).toBe('Token expired Nothing was posted.');
    expect(failureText({ result: { message: 'Not sent. Nothing was posted.' } })).toBe('Not sent. Nothing was posted.');
  });
  it('links to the live post: https only, real posts only', () => {
    const posts = [{ status: 'published', permalink: 'https://www.facebook.com/310298758991390/posts/1' }, { status: 'failed', permalink: 'https://x.test/a' }, { status: 'published', permalink: 'javascript:alert(1)' }];
    const result = { posts } as unknown as ScheduleRow['result'];
    expect(rowLinks(r('facebook', 'done', { result }))).toEqual(['https://www.facebook.com/310298758991390/posts/1']);
    expect(rowLinks(r('facebook', 'done', { result, dry_run: true }))).toEqual([]);
    expect(rowLinks(r('facebook', 'failed', { result }))).toEqual([]);
    expect(rowLinks(r('facebook', 'done'))).toEqual([]);
  });
});

describe('the publish boxes are always shown', () => {
  it('a reason disables the buttons and the text stays; the box keeps its buttons', () => {
    for (const f of ['ItemSchedule', 'ItemPostNow']) {
      const src = readFileSync(join(__dirname, `../components/objective/${f}.tsx`), 'utf8');
      expect(src).toContain('disabledReason?: string');
      expect(src).toMatch(/!locked|locked &&|disabled=\{locked/);
      expect(src).not.toMatch(/consent/i);
    }
  });
});
