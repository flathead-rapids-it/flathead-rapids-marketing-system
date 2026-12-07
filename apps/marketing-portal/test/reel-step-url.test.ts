import { withParams } from '../lib/deeplink';
import { EDITOR_ATTR, setEditorMode } from '../lib/nav';
import {
  DRAFT_KEEP, DRAFT_MAX_AGE_MS, DRAFT_PREFIX, draftHasPicks, dropDraft, listDrafts, loadDraft, newDraftId, parseStep, reachableStep, saveDraft, savedAgo, validDraftId, type ReelDraft,
} from '../lib/reel-draft';

/** A Storage in memory (Jest runs in node). `full` makes setItem throw like a full or blocked store. */
function memStore(full = false) {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { if (full) throw new Error('QuotaExceededError'); m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
    map: m,
  };
}

const draft = (over: Partial<ReelDraft> = {}): ReelDraft => ({
  v: 1, savedAt: 1_000_000, step: 'timing', kind: 'slideshow', track: null, pickedPhotos: [], pickedVideo: [],
  photos: [{ assetId: 'a1', variantId: 'v1', name: 'One', thumbUrl: null }], clips: [{ photoId: 'v1', startBeat: 0, lenBeats: 4 }], photoMs: null,
  motion: 'zoom_in', fadeMs: 250, crops: { v1: { x: 1, y: 2, w: 3, h: 4 } }, title: 'T', musicVol: 50, origVol: 50, ...over,
});

describe('step in the URL', () => {
  it('reads only known steps', () => {
    expect(parseStep('timing')).toBe('timing');
    expect(parseStep('TIMING')).toBeNull();
    expect(parseStep('nope')).toBeNull();
    expect(parseStep(null)).toBeNull();
  });
  it('sets and keeps other params', () => {
    expect(withParams('?draft=abcdefgh', { step: 'media' })).toBe('?draft=abcdefgh&step=media');
    expect(withParams('?step=media&track=t1', { track: null })).toBe('?step=media');
  });
  it('a step the picks do not allow falls back to the photo step', () => {
    const none = { kind: 'slideshow' as const, photosReady: false, hasVideo: false };
    expect(reachableStep('music', none)).toBe('music');
    expect(reachableStep('media', none)).toBe('media');
    expect(reachableStep('timing', none)).toBe('media');
    expect(reachableStep('render', none)).toBe('media');
    expect(reachableStep('render', { ...none, photosReady: true })).toBe('render');
    expect(reachableStep('timing', { kind: 'video', photosReady: false, hasVideo: true })).toBe('timing');
    expect(reachableStep('timing', { kind: 'video', photosReady: true, hasVideo: false })).toBe('media');
  });
});

describe('draft on this device', () => {
  it('makes 8-character IDs and accepts only those', () => {
    const id = newDraftId(() => 0.5);
    expect(id).toMatch(/^[a-z0-9]{8}$/);
    expect(validDraftId(id)).toBe(true);
    expect(validDraftId('../x')).toBe(false);
    expect(validDraftId('ABCDEFGH')).toBe(false);
    expect(validDraftId(null)).toBe(false);
  });
  it('saves and loads the same draft back (photos, cuts, crops)', () => {
    const s = memStore();
    expect(saveDraft(s, 'abcdefgh', draft(), 1_000_000)).toBe(true);
    expect(loadDraft(s, 'abcdefgh', 1_000_000)).toEqual(draft());
  });
  it('a missing, broken, foreign or too old draft is null', () => {
    const s = memStore();
    expect(loadDraft(s, 'abcdefgh')).toBeNull();
    s.setItem(DRAFT_PREFIX + 'abcdefgh', '{not json');
    expect(loadDraft(s, 'abcdefgh')).toBeNull();
    s.setItem(DRAFT_PREFIX + 'abcdefgh', JSON.stringify({ v: 2 }));
    expect(loadDraft(s, 'abcdefgh')).toBeNull();
    saveDraft(s, 'abcdefgh', draft(), 1_000_000);
    expect(loadDraft(s, 'abcdefgh', 1_000_000 + DRAFT_MAX_AGE_MS + 1)).toBeNull();
    expect(loadDraft(s, 'bad id')).toBeNull();
  });
  it('keeps only the newest drafts and lists them newest first', () => {
    const s = memStore();
    const ids = ['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd', 'eeeeeeee', 'ffffffff', 'gggggggg'];
    ids.forEach((id, i) => saveDraft(s, id, draft({ savedAt: 1_000_000 + i }), 1_000_100));
    const list = listDrafts(s, 1_000_100);
    expect(list).toHaveLength(DRAFT_KEEP);
    expect(list[0][0]).toBe('gggggggg');
    expect(loadDraft(s, 'aaaaaaaa', 1_000_100)).toBeNull();
    s.setItem('other-key', 'x');
    expect(listDrafts(s, 1_000_100)).toHaveLength(DRAFT_KEEP);
    dropDraft(s, 'gggggggg');
    expect(listDrafts(s, 1_000_100)[0][0]).toBe('ffffffff');
  });
  it('a full or blocked store says no instead of throwing', () => {
    expect(saveDraft(memStore(true), 'abcdefgh', draft())).toBe(false);
  });
  it('offers back only drafts with a song or a pick', () => {
    expect(draftHasPicks({ track: null, pickedPhotos: [], pickedVideo: [] })).toBe(false);
    expect(draftHasPicks({ track: { audio_id: 't', title: null, artist: null, duration_ms: null, cover_url: null, preview_url: null }, pickedPhotos: [], pickedVideo: [] })).toBe(true);
  });
  it('says when it was saved in plain words', () => {
    expect(savedAgo(0, 10_000)).toBe('just now');
    expect(savedAgo(0, 5 * 60_000)).toBe('5 min ago');
    expect(savedAgo(0, 3 * 3600_000)).toBe('3 h ago');
    expect(savedAgo(0, 30 * 3600_000)).toBe('yesterday');
    expect(savedAgo(0, 72 * 3600_000)).toBe('3 days ago');
  });
});

describe('phone editor mode', () => {
  it('toggles the attribute that hides the tab bar', () => {
    const calls: [string, boolean][] = [];
    const root = { toggleAttribute: (n: string, f: boolean) => { calls.push([n, f]); } };
    setEditorMode(true, root);
    setEditorMode(false, root);
    expect(calls).toEqual([[EDITOR_ATTR, true], [EDITOR_ATTR, false]]);
  });
  it('does nothing without a document', () => {
    expect(() => setEditorMode(true, null)).not.toThrow();
  });
});
