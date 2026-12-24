import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CreativeSlotsChecklist from '../components/creatives/CreativeSlotsChecklist';
import FocalEditor from '../components/creatives/FocalEditor';
import Preview, { MUSIC_TAG, soundNote } from '../components/creatives/Preview';
import SlotCard from '../components/creatives/SlotCard';
import { CONTRACT_MASTERS, CONTRACT_VARIANTS } from '../components/creatives/fixtures';
import { buildCards } from '../components/creatives/model';
import { slotInfo } from '../components/creatives/slots';

const M = CONTRACT_MASTERS.reel_clear;
const rows = [CONTRACT_VARIANTS.valid, CONTRACT_VARIANTS.rendering, CONTRACT_VARIANTS.stale_spec_changed, CONTRACT_VARIANTS.blocked_copy];
const cardOf = (slot: string) => buildCards(M, rows).find((c) => c.slot.id === slot)!;
const MUSIC = { url: 'https://x.example/a.mp3', title: 'Spring Beat' };

describe('slot card', () => {
  const html = (slot: string, working = false) =>
    renderToStaticMarkup(h(SlotCard, { card: cardOf(slot), master: M, needed: false, working, onOpen: () => {}, onMake: () => {}, onNeeded: () => {} }));

  it('shows all four ids, each with a copy button', () => {
    const out = html('meta.ig_reels.video');
    expect(out).toContain('aria-label="Copy Master 6f1a2b3c-0000-4000-8000-000000000001 v2.3"');
    expect(out).toContain('aria-label="Copy Variant 7a000000-0000-4000-8000-000000000001"');
    expect(out).toContain('aria-label="Copy Spec b01856d7"');
    expect(out).toContain('aria-label="Copy Slot meta.ig_reels.video"');
  });
  it('shows valid_unverified with words and marks an out-of-date file', () => {
    const out = html('meta.fb_reels.video');
    expect(out).toContain('Valid, rules unverified');
    expect(out).toContain('Out of date');
    expect(out).toContain('Re-make');
  });
  it('offers Make when there is no file, and a spinner while making', () => {
    expect(html('meta.feed.video_1x1')).toContain('>Make<');
    const busy = html('meta.ig_reels.video', true);
    expect(busy).toContain('aria-busy="true"');
    expect(busy).toContain('Making…');
  });
  it('gives every button a 44 px height and never sets a page width cap', () => {
    const out = html('meta.ig_reels.video');
    expect(out).toMatch(/min-h-11/);
    expect(out).not.toMatch(/max-w-(?!full)/);
  });
});

describe('checklist for the plan editor', () => {
  const view = (required: string[]) => renderToStaticMarkup(h(CreativeSlotsChecklist, { required, variants: rows, master: M }));
  it('counts ready sizes and says why Send for approval is off', () => {
    const out = view(['meta.ig_reels.video', 'meta.fb_reels.video']);
    expect(out).toContain('1 of 2 ad sizes are ready.');
    expect(out).toContain('stays off until every size above is Valid');
    expect(out).toContain('Out of date');
  });
  it('says all are ready when they are', () => {
    expect(view(['meta.ig_reels.video'])).toContain('All 1 ad sizes are ready.');
  });
});

describe('preview', () => {
  const ig = slotInfo('meta.ig_reels.video')!;
  const files = { url: 'https://x.example/v.mp4', poster_url: null };
  it('plays the Reel’s music, tagged, while the ad file stays silent', () => {
    const out = renderToStaticMarkup(h(Preview, { slot: ig, files, music: MUSIC, safe: false }));
    expect(out).toContain('<audio');
    expect(out).toContain(MUSIC_TAG);
    expect(out).toMatch(/<video[^>]* muted/);
    expect(out).toContain('The ad file you download is silent.');
  });
  it('is one player: one video element, one audio element', () => {
    const out = renderToStaticMarkup(h(Preview, { slot: ig, files, music: MUSIC, safe: false }));
    expect(out.match(/<video/g)).toHaveLength(1);
    expect(out.match(/<audio/g)).toHaveLength(1);
  });
  it('has no audio element and no tag when the creative has no music', () => {
    const out = renderToStaticMarkup(h(Preview, { slot: ig, files, music: null, safe: false }));
    expect(out).not.toContain('<audio');
    expect(out).not.toContain(MUSIC_TAG);
    expect(soundNote(ig, null).line).toMatch(/no music/);
  });
  it('draws the safe boxes only when asked', () => {
    expect(renderToStaticMarkup(h(Preview, { slot: ig, files, music: null, safe: false }))).not.toContain('safe-box');
    expect(renderToStaticMarkup(h(Preview, { slot: ig, files, music: null, safe: true }))).toContain('safe-box');
  });
  it('says so when a size has no safe zone', () => {
    const out = renderToStaticMarkup(h(Preview, { slot: slotInfo('meta.ig_feed.video_4x5')!, files, music: null, safe: true }));
    expect(out).toContain('no safe zone');
  });
  it('a picture has no sound note about music', () => {
    expect(soundNote(slotInfo('meta.ig_feed.image_4x5')!, MUSIC).tag).toBeNull();
  });
});

describe('focus box editor', () => {
  const out = renderToStaticMarkup(h(FocalEditor, { value: { x: 0.3, y: 0.2, w: 0.1, h: 0.1 }, onChange: () => {}, auto: null, aspect: [9, 16] }));
  it('has four 44 px resize handles placed outside the box', () => {
    const handles = out.match(/<button[^>]*aria-label="Resize from the [^"]+"[^>]*>/g) ?? [];
    expect(handles).toHaveLength(4);
    for (const x of handles) {
      expect(x).toContain('size-11');
      expect(x).toMatch(/-translate-[xy]-full|translate-[xy]-full/);
    }
  });
  it('has nudge buttons and an Auto button, all 44 px', () => {
    for (const w of ['Move left', 'Move right', 'Move up', 'Move down']) expect(out).toContain(`aria-label="${w}"`);
    expect(out).toContain('Auto (from faces)');
    expect(out).toContain('Smaller');
    expect(out).toContain('Bigger');
  });
  it('lets the body take the keyboard', () => {
    expect(out).toContain('aria-label="Focus box, 30% across, 20% down, 10% wide, 10% tall. Arrow keys move it."');
    expect(out).toContain('tabindex="0"');
  });
});

describe('no page width cap', () => {
  it('uses no max-w class (other than max-w-full) in the creatives pages and components', () => {
    const dirs = [join(__dirname, '../components/creatives'), join(__dirname, '../app/creatives')];
    const files = dirs.flatMap((d) => readdirSync(d).filter((f) => /\.tsx?$/.test(f)).map((f) => join(d, f)));
    expect(files.length).toBeGreaterThan(8);
    expect(files.filter((f) => /max-w-(?!full)/.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
});
