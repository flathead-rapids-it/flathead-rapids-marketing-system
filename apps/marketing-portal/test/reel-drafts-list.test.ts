import { deletePlan, deleteProgress, draftTitle, isAlreadyGone, canDelete, deleteText, draftRows, draftStatus, renderRows, rowKey, sortRows, STUCK_MS } from '../lib/reel-drafts-list';
import type { ReelDraftSummary, ReelRenderSummary } from '../lib/api';
import type { ReelDraft } from '../lib/reel-draft';

const NOW = Date.parse('2026-12-12T10:00:00Z');
const server = (o: Partial<ReelDraftSummary> = {}): ReelDraftSummary => ({ id: 'abcd2345', title: null, step: 'media', photo_count: 4, made_id: null, created_at: '2026-12-11T10:00:00Z', updated_at: '2026-12-11T10:00:00Z', cover_url: 'https://c', ...o });
const local = (o: Partial<ReelDraft> = {}): ReelDraft => ({ v: 1, savedAt: NOW - 1000, step: 'timing', kind: 'slideshow', track: null, pickedPhotos: [{ id: 'p1', thumb_url: 'https://t' } as never], pickedVideo: [], photos: [], clips: null, photoMs: null, motion: 'zoom_in', fadeMs: 0, crops: {}, title: '', musicVol: 100, origVol: 0, ...o });
const render = (o: Partial<ReelRenderSummary> = {}): ReelRenderSummary => ({ id: 'r1', kind: 'slideshow', status: 'failed', error: 'ffmpeg stopped', created_at: '2026-12-12T09:00:00Z', duration_ms: null, ...o });

describe('Drafts view rows', () => {
  it('says each step in plain words', () => {
    expect(draftStatus('music')).toBe('Picking music');
    expect(draftStatus('render')).toBe('Ready to make');
    expect(draftStatus('timing', 'm1')).toBe('Made into a Reel');
    expect(draftStatus(null)).toBe('Draft');
  });

  it('joins server and device drafts into one row per ID', () => {
    const rows = draftRows([server()], [['abcd2345', local()], ['only1234', local({ title: 'Mine' })]]);
    expect(rows.map((r) => [r.id, r.where])).toEqual([['abcd2345', 'both'], ['only1234', 'device']]);
    expect(rows[0].at).toBe(NOW - 1000); // the newer time wins
    expect(rows[1]).toMatchObject({ title: 'Mine', note: 'Only on this device', cover: 'https://t', href: '/reels/new/?draft=only1234' });
  });

  it('opens a made draft on its Reel', () => {
    const [r] = draftRows([server({ made_id: 'm-1' })], []);
    expect(r.href).toBe('/reels/view/?id=m-1');
  });

  it('lists only Reels that are making, stuck or failed', () => {
    const rows = renderRows(
      [render(), render({ id: 'r2', status: 'complete' }), render({ id: 'r3', status: 'processing', created_at: new Date(NOW - 60_000).toISOString() }), render({ id: 'r4', status: 'pending', created_at: new Date(NOW - STUCK_MS - 1000).toISOString() }), render({ id: 'r5', archived_at: 'x' })],
      NOW
    );
    expect(rows.map((r) => [r.id, r.status])).toEqual([['r1', 'Failed to make'], ['r3', 'Making now'], ['r4', 'Stuck while making']]);
    expect(rows[0].note).toBe('ffmpeg stopped');
  });

  it('refuses delete only for a Reel that is still making', () => {
    const rows = renderRows([render({ status: 'processing', created_at: new Date(NOW - 1000).toISOString() }), render({ id: 'r9' })], NOW);
    expect(rows.map(canDelete)).toEqual([false, true]);
    expect(canDelete(draftRows([server()], [])[0])).toBe(true);
  });

  it('sorts newest first and keys by type', () => {
    const rows = sortRows([...renderRows([render()], NOW), ...draftRows([server({ updated_at: '2026-12-12T09:30:00Z' })], [])]);
    expect(rows.map(rowKey)).toEqual(['draft:abcd2345', 'render:r1']);
  });

  it('words the confirm sheet for one and for many', () => {
    const d = draftRows([server({ title: 'Spring' })], []);
    expect(deleteText(d)).toContain('draft "Spring"');
    expect(deleteText([...d, ...renderRows([render()], NOW)])).toBe('Delete 1 draft and 1 unfinished Reel? Draft picks are removed from every device. Reel files are removed for good. Photos stay in the Library.');
  });
});

describe('Drafts delete rules', () => {
  it('a device-only draft never calls the server', () => {
    expect(deletePlan({ type: 'draft', where: 'device' })).toEqual({ local: true, remote: false });
  });
  it('a draft on both drops the device copy and calls the server', () => {
    expect(deletePlan({ type: 'draft', where: 'both' })).toEqual({ local: true, remote: true });
    expect(deletePlan({ type: 'draft', where: 'server' })).toEqual({ local: true, remote: true });
  });
  it('a Reel only calls the server', () => {
    expect(deletePlan({ type: 'render' })).toEqual({ local: false, remote: true });
  });
  it('treats 404 and 405 as already gone', () => {
    expect([404, 405, 500, undefined].map((c) => isAlreadyGone(c))).toEqual([true, true, false, false]);
    // For a Reel, 405 means it was not deleted.
    expect([404, 405].map((c) => isAlreadyGone(c, 'render'))).toEqual([true, false]);
  });
  it('counts progress from 1 and never passes the total', () => {
    expect(deleteProgress(0, 12)).toBe('Deleting 1 of 12');
    expect(deleteProgress(11, 12)).toBe('Deleting 12 of 12');
    expect(deleteProgress(12, 12)).toBe('Deleting 12 of 12');
  });
  it('sorts made drafts last and uses a poster for a Reel row', () => {
    const rows = sortRows([...draftRows([server({ id: 'made0001', made_id: 'm', updated_at: '2026-12-12T09:00:00Z' }), server({ id: 'open0001' })], []), ...renderRows([render({ poster_url: 'https://p' })], NOW)]);
    expect(rows[rows.length - 1].id).toBe('made0001');
    expect(rows.find((r) => r.type === 'render')?.cover).toBe('https://p');
  });
  it('titles an untitled draft by day and picks', () => {
    expect(draftTitle(1, '2026-12-11T10:00:00Z')).toMatch(/^Draft of .+, 1 pick$/);
    expect(draftTitle(0, '2026-12-11T10:00:00Z')).toMatch(/no picks yet$/);
  });
});
