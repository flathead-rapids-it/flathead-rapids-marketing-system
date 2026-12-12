import { songStateOf } from '../components/ReelStage';
import { previewWaitText } from '../components/useStagePhotos';
import { editorLayoutFor } from '../components/ReelPreviewPane';

describe('previewWaitText', () => {
  it('says how many photos are ready while none can be drawn', () => {
    expect(previewWaitText(5, 12, false, 'ready')).toBe('Loading photos 7 of 12');
  });
  it('stops talking about photos once one can be drawn', () => {
    expect(previewWaitText(5, 12, true, 'ready')).toBeNull();
  });
  it('says the song is loading after the photos', () => {
    expect(previewWaitText(0, 12, true, 'loading')).toBe('Loading the song');
  });
  it('is quiet with no song and every photo ready', () => {
    expect(previewWaitText(0, 3, true, 'none')).toBeNull();
    expect(previewWaitText(0, 3, true, 'fallback')).toBeNull();
  });
});

describe('songStateOf', () => {
  const buf = {} as AudioBuffer;
  it('has no song without a url', () => expect(songStateOf(null, null)).toBe('none'));
  it('loads until the decode for this url answers', () => {
    expect(songStateOf('a', null)).toBe('loading');
    expect(songStateOf('b', { url: 'a', buffer: buf, failed: false })).toBe('loading');
  });
  it('is ready with a buffer and falls back when decode failed', () => {
    expect(songStateOf('a', { url: 'a', buffer: buf, failed: false })).toBe('ready');
    expect(songStateOf('a', { url: 'a', buffer: null, failed: true })).toBe('fallback');
  });
});

describe('editorLayoutFor', () => {
  it('picks the phone layout from the first measure', () => {
    expect(editorLayoutFor(390, 844)).toBe('phone');
    expect(editorLayoutFor(1024, 768)).toBe('wide');
    expect(editorLayoutFor(844, 390)).toBe('landscape');
  });
});
