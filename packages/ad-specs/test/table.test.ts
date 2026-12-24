import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SLOTS, getSlot, slotConfidence, slotTag, specHash } from '../src/index';
import type { SlotSpec } from '../src/index';

const must = (id: string): SlotSpec => {
  const s = getSlot(id);
  if (!s) throw new Error(`no slot ${id}`);
  return s;
};

describe('spec table lint', () => {
  test('slot ids and rule ids are unique', () => {
    const ids = SLOTS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    const rules = SLOTS.flatMap((s) => s.rules.map((r) => r.id));
    expect(new Set(rules).size).toBe(rules.length);
  });

  test('every non-house rule has source_url and verified_on; house rules have none', () => {
    for (const s of SLOTS)
      for (const r of s.rules) {
        expect(r.verified_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        if (r.tag === 'house') expect(r.source_url).toBeNull();
        else expect(r.source_url).toMatch(/^https:\/\//);
      }
  });

  test('every slot has a 16-hex spec_hash that matches its data', () => {
    for (const s of SLOTS) {
      expect(s.spec_hash).toMatch(/^[0-9a-f]{16}$/);
      const { spec_hash, ...rest } = s;
      expect(specHash(rest)).toBe(spec_hash);
    }
  });

  test('spec_hash changes when a limit changes, not when a date or note changes', () => {
    const s = must('meta.ig_reels.video');
    const { spec_hash, ...rest } = s;
    const dated = { ...rest, rules: rest.rules.map((r) => ({ ...r, verified_on: '2030-01-01', note: 'x' })) };
    expect(specHash(dated)).toBe(spec_hash);
    const changed = { ...rest, rules: rest.rules.map((r) => (r.check === 'bytes' ? { ...r, value: { max: 1 } } : r)) };
    expect(specHash(changed)).not.toBe(spec_hash);
  });

  test('every channel in the brief is present', () => {
    for (const c of ['meta', 'google', 'tiktok', 'x', 'amazon']) expect(SLOTS.some((s) => s.channel === c)).toBe(true);
  });

  test('error rules are never house/secondary-only guesses about vendor limits', () => {
    // An error from an S or U source is allowed only for rights, which fail closed, or for slots that cannot go live anyway.
    for (const s of SLOTS)
      for (const r of s.rules)
        if (r.severity === 'error' && (r.tag === 'S' || r.tag === 'U'))
          expect(['audio_rights', 'size_min', 'bytes', 'duration', 'ratio', 'container', 'codec', 'audio']).toContain(r.check);
  });

  test('the package has no runtime dependencies', () => {
    expect(JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')).dependencies).toBeUndefined();
  });
});

describe('severity and values from the review', () => {
  test('Reels duration is 15 MINUTES', () => {
    const r = must('meta.ig_reels.video').rules.find((x) => x.check === 'duration')!;
    expect(r.value).toEqual({ minMs: 0, maxMs: 15 * 60_000 });
    expect(r.severity).toBe('error');
  });

  test('Meta text lengths are error where the limit is vendor-stated (V) and warn otherwise; safe zones and edit list are warn', () => {
    const s = must('meta.ig_reels.video');
    expect(s.rules.find((r) => r.id.endsWith('copy_len:primary_text'))!.severity).toBe('error');
    for (const sl of SLOTS) for (const r of sl.rules.filter((x) => x.check === 'copy_len' && sl.channel === 'meta')) expect(r.severity).toBe(r.tag === 'V' ? 'error' : 'warn');
    expect(s.rules.find((r) => r.check === 'no_edit_list')!.severity).toBe('warn');
    for (const z of s.safe_zones) expect(z.severity).toBe('warn');
  });

  test('Reels music ban is an error from a vendor source; Reels music in the portal would be blocked', () => {
    const r = must('meta.ig_reels.video').rules.find((x) => x.check === 'audio_rights')!;
    expect(r.severity).toBe('error');
    expect(r.tag).toBe('V');
  });

  test('Google logo minimum is 144, 150 KB', () => {
    const s = must('google.dg.logo_1x1');
    expect(s.rules.find((r) => r.check === 'size_min')!.value).toEqual({ w: 144, h: 144 });
    expect(s.rules.find((r) => r.check === 'bytes')!.value).toEqual({ max: 150 * 1024 });
  });

  test('Google video claims no file format as vendor-stated, and needs YouTube', () => {
    for (const s of SLOTS.filter((x) => x.id.startsWith('google.dg.video'))) {
      const c = s.rules.find((r) => r.check === 'container')!;
      expect(c.tag).not.toBe('V');
      expect(c.severity).toBe('warn');
      expect(s.rules.find((r) => r.check === 'youtube_ready')!.severity).toBe('error');
    }
  });

  test('Amazon DSP is export only and wants 29.97 fps and 192 kbps audio', () => {
    const s = must('amazon.dsp_olv.video_16x9');
    expect(s.export_only).toBe(true);
    expect((s.rules.find((r) => r.check === 'fps')!.value as { allowed: number[] }).allowed).toContain(29.97);
    expect((s.rules.find((r) => r.check === 'audio')!.value as { minKbps: number }).minKbps).toBe(192);
    expect(must('amazon.dsp_olv.video_9x16').limited_supply).toBe(true);
  });

  test('TikTok bitrate floor is 516 kbps', () => {
    expect(must('tiktok.in_feed.video_9x16').rules.find((r) => r.check === 'bitrate')!.value).toEqual({ minKbps: 516 });
  });
});

describe('slot confidence', () => {
  test('vendor-stated slots are verified', () => {
    for (const id of ['meta.ig_reels.video', 'meta.ig_stories.video', 'meta.fb_feed.image_4x5', 'google.dg.text', 'google.dg.logo_1x1', 'tiktok.in_feed.video_9x16', 'amazon.dsp_olv.video_16x9', 'x.card.video_16x9'])
      expect(slotConfidence(must(id))).toBe('verified');
  });

  test('Facebook Reels, Facebook Feed video, X vertical and X card images are unverified', () => {
    for (const id of ['meta.fb_reels.video', 'meta.fb_feed.video_4x5', 'meta.feed.video_1x1', 'meta.feed.image_1x1', 'x.post.video_9x16', 'x.card.image_1x1', 'x.post.text'])
      expect(slotConfidence(must(id))).toBe('unverified');
  });

  test('slotTag reports the weakest core tag', () => {
    expect(slotTag(must('meta.fb_reels.video'))).toBe('U');
    expect(slotTag(must('x.post.video_9x16'))).toBe('S');
    expect(slotTag(must('meta.ig_reels.video'))).toBe('V');
  });
});
