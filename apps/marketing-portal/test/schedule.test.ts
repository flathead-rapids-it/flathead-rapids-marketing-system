import {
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
