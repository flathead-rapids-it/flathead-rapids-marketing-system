import {
  byDay, calendarItem, dayKey, duplicateBody, loadStarted, loadUpcoming, monthGrid, monthRange, parseDay, parseMonth, shiftMonth, timeLabel, validZone,
} from '../lib/mail-calendar';
import { SEND } from './helpers/mail';

const Z = 'America/Denver';

describe('month grid', () => {
  it('starts on the Sunday on or before the 1st and ends on a Saturday', () => {
    const g = monthGrid('2026-12'); // 1 Dec 2026 is a Tuesday
    expect(g[0][0].day).toBe('2026-11-29');
    expect(g[0][2]).toEqual({ day: '2026-12-01', inMonth: true });
    expect(g[g.length - 1][6].day).toBe('2027-01-02');
    expect(g.every((w) => w.length === 7)).toBe(true);
    expect(g.flat().filter((c) => c.inMonth)).toHaveLength(31);
  });
  it('is exactly 4 weeks for a February that starts on a Sunday, 6 when it needs them', () => {
    expect(monthGrid('2026-02')).toHaveLength(4);
    expect(monthGrid('2026-08')).toHaveLength(6);
  });
  it('moves across a year', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-05', 0)).toBe('2026-05');
  });
  it('asks the service for one extra day on each side', () => {
    expect(monthRange('2026-12')).toEqual({ from: '2026-11-30', to: '2027-01-01' });
  });
});

describe('address values', () => {
  it('accepts only real months and days', () => {
    expect(parseMonth('2026-12')).toBe('2026-12');
    expect(parseMonth('2026-13')).toBeNull();
    expect(parseMonth('x')).toBeNull();
    expect(parseDay('2026-12-20')).toBe('2026-12-20');
    expect(parseDay('2026-02-30')).toBeNull();
    expect(parseDay(null)).toBeNull();
  });
  it('falls back to the default zone for a zone it does not know', () => {
    expect(validZone('Europe/Paris')).toBe('Europe/Paris');
    expect(validZone('Not/AZone')).toBe('America/Denver');
    expect(validZone(null)).toBe('America/Denver');
  });
});

describe('club days', () => {
  it('puts a time on the club day, not the UTC day', () => {
    expect(dayKey('2026-12-21T03:30:00Z', Z)).toBe('2026-12-20'); // 8:30 PM on the 20th in Denver
    expect(dayKey('2026-12-21T07:00:00Z', Z)).toBe('2026-12-21');
    expect(timeLabel('2026-12-20T16:00:00Z', Z)).toBe('9:00 AM');
  });
  it('groups by day, earliest first, and counts an email once', () => {
    const a = { id: 'a', name: 'A', status: 'scheduled' as const, at: '2026-12-20T18:00:00Z' };
    const b = { id: 'b', name: 'B', status: 'sent' as const, at: '2026-12-20T16:00:00Z' };
    const m = byDay([a, b, { ...a }], Z);
    expect([...m.keys()]).toEqual(['2026-12-20']);
    expect(m.get('2026-12-20')?.map((x) => x.id)).toEqual(['b', 'a']);
  });
  it('dates scheduled emails by their time, started ones by when they started, and drafts not at all', () => {
    const base = { id: 'x', name: 'X', scheduled_at: '2026-12-20T16:00:00Z', started_at: null };
    expect(calendarItem({ ...base, status: 'scheduled' })?.at).toBe('2026-12-20T16:00:00Z');
    expect(calendarItem({ ...base, status: 'sent', started_at: '2026-12-20T16:05:00Z' })?.at).toBe('2026-12-20T16:05:00Z');
    expect(calendarItem({ ...base, status: 'draft' })).toBeNull();
    expect(calendarItem({ ...base, status: 'canceled', scheduled_at: null })).toBeNull();
  });
});

describe('loading', () => {
  it('pages the dated report list until a short page, and asks for the padded month', async () => {
    const calls: { from?: string; to?: string; offset?: number }[] = [];
    const full = Array.from({ length: 100 }, (_, i) => ({ id: String(i) }));
    const totals = { reportSendsInRange: async (f: { from?: string; to?: string; offset?: number }) => { calls.push(f); return { data: (f.offset === 0 ? full : [{ id: 'last' }]) as never[] }; } };
    const rows = await loadStarted(totals as never, '2026-12');
    expect(rows).toHaveLength(101);
    expect(calls.map((c) => c.offset)).toEqual([0, 100]);
    expect(calls[0]).toMatchObject({ from: '2026-11-30', to: '2027-01-01' });
  });
  it('reads scheduled, starting, sending and paused emails', async () => {
    const seen: (string | null | undefined)[] = [];
    const api = { sends: async (f: { status?: string | null }) => { seen.push(f.status); return { data: [{ id: String(f.status) }] as never[] }; } };
    const rows = await loadUpcoming(api as never);
    expect(seen.sort()).toEqual(['paused', 'queued', 'scheduled', 'sending']);
    expect(rows).toHaveLength(4);
  });
});

describe('duplicate', () => {
  it('copies type, sender, content and purpose, names it, and sends the audience by its group', () => {
    const s = { ...SEND, type: 'guaranteed' as const, purpose: 'Safety notice', audience: { deliver_to: 'contacts', rule: { group_id: 'g1' }, source: { group_id: 'g1' }, as_of: '2026-12-01' } };
    expect(duplicateBody(s)).toEqual({ name: 'Copy of Saturday games', type: 'guaranteed', sender_id: s.sender_id, content_version_id: s.content_version_id, audience: { group_id: 'g1', deliver_to: 'contacts' }, purpose: 'Safety notice' });
  });
  it('uses the rule when the audience has no source, and never copies the test time or a schedule', () => {
    const b = duplicateBody({ ...SEND, test_sent_at: '2026-12-14T08:00:00Z', scheduled_at: '2026-12-20T16:00:00Z' });
    expect(b).toMatchObject({ audience: { rule: {}, deliver_to: 'contacts' } });
    expect(Object.keys(b)).not.toEqual(expect.arrayContaining(['test_sent_at', 'scheduled_at', 'status', 'purpose']));
  });
});
