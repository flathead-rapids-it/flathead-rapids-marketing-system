import { GROUP_MS, HANDOFF_PREFIX, NOTE_MAX, actorName, groupHistory, isHandoff, noteLeft, noteToSend } from '../lib/thread';
import type { HistoryRow } from '../lib/objectives';

const row = (action: string, actor: string, sec: number, reason: string | null = null): HistoryRow => ({ item_id: 'i1', action, actor, reason, created_at: new Date(Date.UTC(2026, 11, 10, 17, 0, sec)).toISOString() });

describe('noteToSend', () => {
  it('rejects empty text', () => expect(noteToSend('   ', false)).toEqual({ ok: false, error: 'Write a note first.' }));
  it('accepts exactly 1000 characters and rejects 1001', () => {
    expect(noteToSend('a'.repeat(NOTE_MAX), false)).toEqual({ ok: true, text: 'a'.repeat(NOTE_MAX) });
    const bad = noteToSend('a'.repeat(NOTE_MAX + 1), false);
    expect(bad.ok).toBe(false);
  });
  it('counts the handoff prefix against the limit', () => {
    expect(noteToSend('a'.repeat(NOTE_MAX - HANDOFF_PREFIX.length), true).ok).toBe(true);
    expect(noteToSend('a'.repeat(NOTE_MAX - HANDOFF_PREFIX.length + 1), true).ok).toBe(false);
    expect(noteLeft('abc', true)).toBe(NOTE_MAX - HANDOFF_PREFIX.length - 3);
  });
  it('prefixes a handoff note and trims', () => expect(noteToSend('  bring photos ', true)).toEqual({ ok: true, text: `${HANDOFF_PREFIX}bring photos` }));
});

describe('actorName', () => {
  it('maps my id to You, others to a stable tag, none to the system', () => {
    expect(actorName('abc-1234', 'abc-1234')).toBe('You');
    expect(actorName('0000-ABCD', 'x')).toBe('Teammate abcd');
    expect(actorName(null, 'x')).toBe('The system');
  });
});

describe('groupHistory', () => {
  it('merges same person, same action, close in time', () => {
    const g = groupHistory([row('edited', 'a', 0), row('edited', 'a', 60), row('edited', 'b', 90)]);
    expect(g.map((x) => x.rows.length)).toEqual([2, 1]);
  });
  it('does not merge across the time limit', () => {
    const g = groupHistory([row('edited', 'a', 0), row('edited', 'a', GROUP_MS / 1000 + 1)]);
    expect(g).toHaveLength(2);
  });
  it('never merges comments, and keeps order', () => {
    const g = groupHistory([row('comment', 'a', 0, 'x'), row('comment', 'a', 5, 'y')]);
    expect(g.map((x) => x.first.reason)).toEqual(['x', 'y']);
  });
  it('detects handoff notes', () => expect(isHandoff(row('comment', 'a', 0, `${HANDOFF_PREFIX}hi`))).toBe(true));
});
