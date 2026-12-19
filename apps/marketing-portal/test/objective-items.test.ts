import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Item, ItemReel } from '../lib/objectives';
import { addPost, closedLine, emptyText, needsLine, parseAdd, posterQueries, reelHint, rowView, sendReason } from '../lib/objectiveItems';

const reel = (o: Partial<ItemReel> = {}): ItemReel => ({ item_id: 'i', render_id: 'r1', audio_id: null, audio_title: null, audio_artist: null, audio_duration_ms: null, audio_volume: null, video_volume: null, share_to_feed: true, cover_ms: null, is_ai_generated: false, ...o });
const item = (o: Partial<Item> = {}): Item => ({ id: 'i1', objective_id: 'o', objective_status: 'active', kind: 'reel', channels: ['facebook'], caption: 'Hi', link_url: null, state: 'draft', rejected_reason: null, approved_by: null, created_at: '', assets: [], reel: null, ...o });
const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

describe('add param', () => {
  it('opens the form for image and reel only', () => {
    expect(parseAdd('image')).toBe('image');
    expect(parseAdd('reel')).toBe('reel');
    for (const v of ['1', '', 'photo', null, undefined]) expect(parseAdd(v)).toBeNull();
  });
});

describe('empty states', () => {
  it('differ by role and objective state', () => {
    const t = (status: any, canWrite: boolean) => emptyText({ status, canWrite });
    const all = [t('active', true), t('paused', true), t('active', false), t('ended', true), t('archived', false)];
    expect(new Set(all).size).toBe(all.length);
    expect(t('ended', true)).toMatch(/ended/);
    expect(t('active', false)).toMatch(/can edit/);
    expect(t('active', true)).toMatch(/Add the first/);
  });
  it('closed objectives say view only; open ones say nothing', () => {
    expect(closedLine('ended')).toMatch(/view only/);
    expect(closedLine('archived')).toMatch(/view only/);
    expect(closedLine('active')).toBeNull();
    expect(closedLine('paused')).toBeNull();
  });
});

describe('what a post needs', () => {
  it('names the missing parts in plain words', () => {
    expect(needsLine({ kind: 'reel', caption: 'x', channels: ['facebook'], hasMedia: false })).toBe('Needs a Reel');
    expect(needsLine({ kind: 'image', caption: '', channels: [], hasMedia: false })).toBe('Needs a photo, a caption and a channel');
    expect(needsLine({ kind: 'image', caption: 'x', channels: ['facebook'], hasMedia: true })).toBe('');
  });
  it('a draft Reel post with no Reel has a Needs a Reel line and a Send reason', () => {
    const i = item();
    expect(rowView(i).needs).toBe('Needs a Reel');
    expect(rowView(i).showSend).toBe(true);
    expect(sendReason(i)).toBe('Needs a Reel');
  });
  it('a complete post can be sent; a gone or failed Reel cannot', () => {
    expect(sendReason(item({ reel: reel({ state: 'ready' }) }))).toBeNull();
    expect(sendReason(item({ reel: reel({ state: 'failed' }) }))).toMatch(/failed/);
    expect(sendReason(item({ reel: reel({ missing: true }) }))).toMatch(/gone/);
  });
  it('only drafts show Send', () => {
    expect(rowView(item({ state: 'approved', reel: reel() })).showSend).toBe(false);
  });
});

describe('Reel hint on a row', () => {
  it('reads each state', () => {
    expect(reelHint(null)).toBeNull();
    expect(reelHint(reel({ state: 'ready' }))?.short).toBe('Ready');
    expect(reelHint(reel({ state: 'making' }))?.short).toBe('Making');
    expect(reelHint(reel({ state: 'failed' }))?.tone).toBe('bad');
    expect(reelHint(reel({ state: 'missing' }))?.short).toBe('Gone');
    expect(reelHint(reel({ state: 'ready', hidden: true }))?.short).toBe('Hidden');
  });
  it('an older server sends no state: no hint, no invented one', () => {
    expect(reelHint(reel())).toBeNull();
  });
  it('no poster lookup for a missing Reel or a photo post', () => {
    expect(rowView(item({ reel: reel({ missing: true }) })).posterOf).toBeNull();
    expect(rowView(item({ kind: 'image' })).posterOf).toBeNull();
    expect(rowView(item({ reel: reel() })).posterOf).toBe('r1');
  });
});

describe('poster queries', () => {
  it('none for no Reels, one call per 50, no duplicates', () => {
    expect(posterQueries([null, undefined])).toEqual([]);
    expect(posterQueries(['a', 'a', 'b'])).toEqual(['/studio/v1/reels?limit=2&ids=a,b']);
    const ids = Array.from({ length: 50 + 1 }, (_, n) => `id${n}`);
    expect(posterQueries(ids)).toHaveLength(2);
    expect(posterQueries(ids)[1]).toBe('/studio/v1/reels?limit=1&ids=id50');
  });
});

describe('addPost', () => {
  const made = item({ id: 'new' });
  const mk = (over: Record<string, jest.Mock> = {}) => ({ createItem: jest.fn().mockResolvedValue(made), setReel: jest.fn().mockResolvedValue({}), addPhoto: jest.fn().mockResolvedValue({}), ...over });
  const base = { kind: 'reel' as const, channels: ['facebook' as const], caption: 'c', link: ' ', media: null };
  it('skip media: one call, a draft, marked skipped', async () => {
    const api = mk();
    const r = await addPost(api, 'o', base);
    expect(api.createItem).toHaveBeenCalledWith('o', { kind: 'reel', channels: ['facebook'], caption: 'c', link_url: undefined });
    expect(api.setReel).not.toHaveBeenCalled();
    expect(r).toEqual({ item: made, error: null, skipped: true });
  });
  it('Reel: creates, then attaches', async () => {
    const api = mk();
    const r = await addPost(api, 'o', { ...base, media: { type: 'reel', renderId: 'r9' } });
    expect(api.setReel).toHaveBeenCalledWith('o', 'new', 'r9');
    expect(r.error).toBeNull();
    expect(r.skipped).toBe(false);
  });
  it('photo: creates, then adds the photo', async () => {
    const api = mk();
    await addPost(api, 'o', { ...base, kind: 'image', media: { type: 'photo', variantId: 'v1' } });
    expect(api.addPhoto).toHaveBeenCalledWith('o', 'new', 'v1');
  });
  it('failed second call: keeps the post and carries the error', async () => {
    const api = mk({ setReel: jest.fn().mockRejectedValue(new Error('Reel is not complete yet')) });
    const r = await addPost(api, 'o', { ...base, media: { type: 'reel', renderId: 'r9' } });
    expect(r.item).toBe(made);
    expect(r.error).toMatch(/post was added/);
    expect(r.error).toMatch(/Reel is not complete yet/);
  });
  it('failed first call: throws, nothing to attach', async () => {
    const api = mk({ createItem: jest.fn().mockRejectedValue(new Error('nope')) });
    await expect(addPost(api, 'o', { ...base, media: { type: 'reel', renderId: 'r9' } })).rejects.toThrow('nope');
    expect(api.setReel).not.toHaveBeenCalled();
  });
});

describe('screens', () => {
  it('the list opens the form only for a parsed add value, and only for people who can write', () => {
    const s = src('components/objective/ItemsTab.tsx');
    expect(s).toContain('parseAdd(addParam)');
    expect(s).toContain('add && canWrite && !closed');
  });
  it('the add form uses the shared Reel picker and keeps the Facebook-first toggle', () => {
    const s = src('components/objective/AddItem.tsx');
    expect(s).toContain("from '../reel/ReelPicker'");
    expect(s).toContain('toggleChannel(');
    expect(s).toContain('Skip');
  });
});
