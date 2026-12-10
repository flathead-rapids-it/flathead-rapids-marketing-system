import { musicLoading, IPHONE_NOTE, NO_MUSIC_LINE, NO_PREVIEW_LINE, checkText, isIPhone, playerNote, playerNotice, clampVolume, reelMusicBody, reelVolumeBody, renderMusicDiffers, savedTrackLabel } from '../lib/reelMusic';
import { reelNotes } from '../lib/campaigns';
import type { ItemReel } from '../lib/objectives';
import type { AudioTrack } from '../lib/api';

const reel: ItemReel = {
  item_id: 'i1', render_id: 'r1', audio_id: '555', audio_title: 'Go', audio_artist: 'Dhruv', audio_duration_ms: null,
  audio_volume: 60, video_volume: 40, share_to_feed: false, cover_ms: 1200, is_ai_generated: true,
};
const track: AudioTrack = { audio_id: '777', title: 'New', artist: 'Band', duration_ms: 90000, cover_url: null, preview_url: 'https://x/p.mp4' };

describe('musicLoading', () => {
  it('waits while a saved track has no preview link, never plays silent', () => {
    expect(musicLoading('555', null, false)).toBe(true);
    expect(musicLoading('555', 'https://x/p.mp4', false)).toBe(false);
    expect(musicLoading('555', null, true)).toBe(false);
    expect(musicLoading(null, null, false)).toBe(false);
  });
});

describe('reel music body', () => {
  it('keeps every other field, because PUT replaces the row', () => {
    expect(reelMusicBody(reel, { track, audio_volume: 70, video_volume: 20 })).toEqual({
      render_id: 'r1', share_to_feed: false, is_ai_generated: true, cover_ms: 1200,
      audio_id: '777', audio_title: 'New', audio_artist: 'Band', audio_duration_ms: 90000, audio_volume: 70, video_volume: 20,
    });
  });
  it("'use the render's music' sends no track, so the server copies it", () => {
    const b = reelMusicBody(reel, { renderTrack: true });
    expect(b).not.toHaveProperty('audio_id');
    expect(b).toMatchObject({ render_id: 'r1', share_to_feed: false, cover_ms: 1200 });
  });
  it('volumes change only the volumes', () => {
    expect(reelVolumeBody(reel, 10, 90)).toMatchObject({ audio_id: '555', audio_title: 'Go', audio_volume: 10, video_volume: 90 });
  });
  it('clamps volumes to 1 to 100', () => {
    expect([clampVolume(0), clampVolume(250), clampVolume(55.4), clampVolume(NaN)]).toEqual([1, 100, 55, 100]);
  });
});

describe('words', () => {
  it('names the saved track, or says there is none', () => {
    expect(savedTrackLabel(reel)).toBe('Go by Dhruv');
    expect(savedTrackLabel({ audio_id: null, audio_title: null, audio_artist: null })).toBeNull();
  });
  it('offers the render music only when it differs', () => {
    expect(renderMusicDiffers({ audio_id: null }, { audio_id: '555' })).toBe(true);
    expect(renderMusicDiffers({ audio_id: '555' }, { audio_id: '555' })).toBe(false);
    expect(renderMusicDiffers({ audio_id: '555' }, { audio_id: null })).toBe(false);
  });
  it('shows what the post saved, not "No music chosen" (the bug on item 8142eff8)', () => {
    expect(reelNotes(['instagram'], reel).join(' ')).toMatch(/music plays \(Go by Dhruv\)/);
    expect(reelNotes(['instagram'], null).join(' ')).toMatch(/No music chosen/);
  });
  it('the check result is plain', () => {
    expect(checkText({ accepted: true, status_code: 'FINISHED', message: 'Music accepted by Instagram. Nothing was posted.', audio_configuration: { audio_id: '555', audio_volume: 60, video_volume: 40 } })).toMatch(/track 555, music 60%/);
    expect(checkText({ accepted: false, status_code: 'ERROR', message: 'Instagram did not accept this Reel (ERROR). Nothing was posted.', audio_configuration: null })).not.toMatch(/Sent/);
  });
});

describe('one player: notes and notices', () => {
  it('says once that Instagram adds the music, and Facebook only when it is a channel', () => {
    expect(playerNote(['instagram'])).toBe('Instagram adds the music when it posts.');
    expect(playerNote(['instagram', 'facebook'])).toMatch(/Facebook posts the video without it/);
  });
  it('no track: says the video plays with its own sound; track fine: no notice; gave up: one plain line', () => {
    expect(playerNotice(null, false)).toBe(NO_MUSIC_LINE);
    expect(playerNotice('555', false)).toBeNull();
    expect(playerNotice('555', true)).toBe(NO_PREVIEW_LINE);
  });
  it('the iPhone note is only for iPhone and iPad', () => {
    expect(isIPhone('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe(true);
    expect(isIPhone('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe(true);
    expect(isIPhone('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe(false);
    expect(isIPhone('Mozilla/5.0 (Linux; Android 14)')).toBe(false);
    expect(IPHONE_NOTE.length).toBeLessThan(90);
  });
});
