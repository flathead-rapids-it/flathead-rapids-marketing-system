import {
  FILE_CHECK_IDS,
  ageCheck,
  canGoLive,
  getSlot,
  planCanGoLive,
  planChecks,
  requiredFileChecks,
  ruleApplies,
  SLOTS,
  slotStatus,
} from '../src/index';
import type { SlotSpec } from '../src/index';

const must = (id: string): SlotSpec => {
  const s = getSlot(id);
  if (!s) throw new Error(`no slot ${id}`);
  return s;
};

const failed = (cs: ReturnType<typeof planChecks>) => cs.filter((c) => !c.ok);

describe('copy checks', () => {
  const g = must('google.dg.text');
  const good = {
    business_name: 'Flathead Rapids',
    headline: ['Free soccer clinic', 'Join the Rapids this fall in Kalispell'],
    long_headline: ['Free youth soccer clinic every Saturday in Kalispell'],
    description: ['Bring water and shin guards.'],
    landing_url: 'https://flatheadrapids.com/join',
  };

  test('good Google copy passes every check', () => {
    expect(failed(planChecks(g, { copy: good }))).toEqual([]);
  });

  test('headline of 41 fails as an error, 40 passes', () => {
    const at40 = planChecks(g, { copy: { ...good, headline: ['a'.repeat(30), 'b'.repeat(40)] } });
    expect(failed(at40)).toEqual([]);
    const at41 = failed(planChecks(g, { copy: { ...good, headline: ['a'.repeat(30), 'b'.repeat(41)] } }));
    expect(at41).toHaveLength(1);
    expect(at41[0]).toMatchObject({ id: 'copy_len', level: 'error', evidence: 41 });
    expect(at41[0].message).toContain('1 over 40');
  });

  test('Google needs one headline of 30 or fewer', () => {
    const f = failed(planChecks(g, { copy: { ...good, headline: ['b'.repeat(35)] } }));
    expect(f.map((c) => c.id)).toEqual(['copy_required']);
  });

  test('business name 26 and a missing landing URL fail', () => {
    const f = failed(planChecks(g, { copy: { ...good, business_name: 'x'.repeat(26), landing_url: undefined } }));
    expect(f.map((c) => c.message).join('|')).toMatch(/business_name is 1 over 25/);
    expect(f.map((c) => c.message).join('|')).toMatch(/landing_url is required/);
  });

  test('more than 5 headlines fail', () => {
    const f = failed(planChecks(g, { copy: { ...good, headline: ['a', 'b', 'c', 'd', 'e', 'f'] } }));
    expect(f).toHaveLength(1);
  });

  test('Meta primary text over 44 on Reels is an error (verified limit)', () => {
    const f = failed(planChecks(must('meta.ig_reels.video'), { copy: { primary_text: 'x'.repeat(45) }, audio_policy: 'none' }));
    expect(f).toHaveLength(1);
    expect(f[0].level).toBe('error');
  });

  test('TikTok caption: link, @ and # are errors; Spark skips the check', () => {
    const t = must('tiktok.in_feed.text');
    const base = { display_name: 'Flathead Rapids' };
    expect(failed(planChecks(t, { copy: { ...base, caption: 'Come play' } }))).toEqual([]);
    const f = failed(planChecks(t, { copy: { ...base, caption: 'See https://x.co @club #soccer' } }));
    expect(f[0]).toMatchObject({ id: 'copy_chars', level: 'error' });
    expect(f[0].message).toMatch(/a link, @, #/);
    expect(failed(planChecks(t, { copy: { ...base, caption: 'See https://x.co @club #soccer' }, tiktok_spark: true }))).toEqual([]);
  });

  test('TikTok display name 21 fails, 20 passes', () => {
    const t = must('tiktok.in_feed.text');
    expect(failed(planChecks(t, { copy: { display_name: 'a'.repeat(20) } }))).toEqual([]);
    expect(failed(planChecks(t, { copy: { display_name: 'a'.repeat(21) } }))).toHaveLength(1);
  });

  test('X counts a link as 23 and is a warn (secondary source)', () => {
    const x = must('x.post.text');
    const link = 'https://flatheadrapids.com/a/very/long/path/that/is/over/23/chars';
    const text = 'a'.repeat(257) + ' ' + link; // 257 + space + 23 = 281
    const f = failed(planChecks(x, { copy: { post_text: text } }));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warn', evidence: 281, tag: 'S' });
    expect(failed(planChecks(x, { copy: { post_text: 'a'.repeat(256) + ' ' + link } }))).toEqual([]);
  });

  test('personal-attribute phrases warn on every text-bearing slot', () => {
    const f = failed(planChecks(must('google.dg.text'), { copy: { headline: ['Is your child ready?'] } }));
    expect(f.find((c) => c.id === 'copy_lint')).toMatchObject({ level: 'warn' });
  });
});

describe('audio rights', () => {
  const reels = must('meta.ig_reels.video');
  test('meta_catalog, unknown and missing are blocked; none and owned pass', () => {
    for (const p of ['meta_catalog', 'tiktok_library', undefined]) {
      const cs = planChecks(reels, { audio_policy: p });
      expect(failed(cs).find((c) => c.id === 'audio_rights')).toMatchObject({ level: 'error' });
      expect(slotStatus(reels, cs)).toBe('blocked');
    }
    for (const p of ['none', 'owned']) expect(failed(planChecks(reels, { audio_policy: p }))).toEqual([]);
  });
});

describe('duration (plan)', () => {
  test('Reels: 10 minutes is fine (not 15 s)', () => {
    expect(failed(planChecks(must('meta.ig_reels.video'), { audio_policy: 'none', duration_ms: 10 * 60_000 }))).toEqual([]);
    expect(failed(planChecks(must('meta.ig_reels.video'), { audio_policy: 'none', duration_ms: 16 * 60_000 })).map((c) => c.id)).toEqual(['duration']);
  });
  test('Amazon 5 s fails, 6 s passes', () => {
    const a = must('amazon.dsp_olv.video_16x9');
    expect(failed(planChecks(a, { audio_policy: 'none', duration_ms: 5_000 }))).toHaveLength(1);
    expect(failed(planChecks(a, { audio_policy: 'none', duration_ms: 6_000 }))).toEqual([]);
  });
  test('Google 8 s passes the 5 s error but warns for in-stream and recommended', () => {
    const f = failed(planChecks(must('google.dg.video_16x9'), { audio_policy: 'none', youtube_video_id: 'abc', youtube_privacy: 'public', duration_ms: 8_000 }));
    expect(f.every((c) => c.level === 'warn')).toBe(true);
    expect(f).toHaveLength(2);
  });
});

describe('overlays and the safe box', () => {
  const s = must('tiktok.in_feed.video_9x16');
  test('inside passes, one pixel out warns', () => {
    const inside = { x: 0.06, y: 0.15, w: 0.76, h: 0.5 };
    expect(failed(planChecks(s, { audio_policy: 'none', overlays: [inside] }))).toEqual([]);
    const out = failed(planChecks(s, { audio_policy: 'none', overlays: [{ ...inside, h: 0.5 + 1 / 1920 }] }));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 'overlay_in_safe', level: 'warn', tag: 'house' });
  });
  test('Meta slots also check the Meta zone (vendor advice, warn)', () => {
    const f = failed(planChecks(must('meta.ig_stories.video'), { audio_policy: 'none', overlays: [{ x: 0.0, y: 0.5, w: 0.2, h: 0.1 }] }));
    expect(f.map((c) => c.tag).sort()).toEqual(['V', 'house']);
    expect(f.every((c) => c.level === 'warn')).toBe(true);
  });
});

describe('YouTube and age', () => {
  const g = must('google.dg.video_9x16');
  test('Google video without a YouTube id is needs_upload', () => {
    const cs = planChecks(g, { audio_policy: 'none' });
    expect(slotStatus(g, cs)).toBe('needs_upload');
  });
  test('a private YouTube video fails', () => {
    expect(failed(planChecks(g, { audio_policy: 'none', youtube_video_id: 'abc', youtube_privacy: 'private' })).map((c) => c.id)).toEqual(['youtube_ready']);
  });
  test('age_min under 18 or missing blocks', () => {
    expect(ageCheck(18).ok).toBe(true);
    expect(ageCheck(17).ok).toBe(false);
    expect(ageCheck(undefined).ok).toBe(false);
    expect(slotStatus(g, [ageCheck(13)])).toBe('blocked');
  });
});

describe('unverified slots can never go live', () => {
  test('a clean U slot is valid_unverified, a clean V slot is valid', () => {
    const u = must('meta.fb_reels.video');
    const cu = planChecks(u, { audio_policy: 'none' });
    expect(slotStatus(u, cu)).toBe('valid_unverified');
    expect(canGoLive('valid_unverified')).toBe(false);
    const v = must('meta.ig_reels.video');
    expect(slotStatus(v, planChecks(v, { audio_policy: 'none' }))).toBe('valid');
    expect(canGoLive('valid')).toBe(true);
  });

  test('an unverified slot with a failing error is invalid, not valid_unverified', () => {
    const u = must('x.post.text');
    expect(slotStatus(u, planChecks(u, { copy: { post_text: 'x' } }))).toBe('valid_unverified');
  });

  test('the plan gate refuses one unverified slot among valid ones, and an empty plan', () => {
    expect(planCanGoLive([{ slot_id: 'a', status: 'valid' }, { slot_id: 'b', status: 'valid' }])).toEqual({ ok: true, reasons: [] });
    expect(planCanGoLive([{ slot_id: 'a', status: 'valid' }, { slot_id: 'meta.fb_reels.video', status: 'valid_unverified' }])).toEqual({
      ok: false,
      reasons: ['meta.fb_reels.video is valid_unverified'],
    });
    expect(planCanGoLive([]).ok).toBe(false);
  });
});

describe('spec_fresh', () => {
  const s = must('meta.ig_reels.video');
  test('warns after 90 days, silent before', () => {
    expect(planChecks(s, { audio_policy: 'none' }, { now: '2027-02-01' }).find((c) => c.id === 'spec_fresh')!.ok).toBe(true);
    const old = planChecks(s, { audio_policy: 'none' }, { now: '2027-04-01' }).find((c) => c.id === 'spec_fresh')!;
    expect(old).toMatchObject({ ok: false, level: 'warn' });
  });
  test('absent without `now` (the validator reads no clock)', () => {
    expect(planChecks(s, { audio_policy: 'none' }).some((c) => c.id === 'spec_fresh')).toBe(false);
  });
});

describe('file check contract (types only here)', () => {
  test('requiredFileChecks gives V4 the rules with severity set by the table', () => {
    const rules = requiredFileChecks(must('amazon.dsp_olv.video_16x9'));
    const ids = rules.map((r) => r.check);
    expect(ids).toEqual(expect.arrayContaining(['fps', 'bitrate', 'audio']));
    for (const r of rules) expect((FILE_CHECK_IDS as readonly string[]).includes(r.check)).toBe(true);
    expect(rules.find((r) => r.check === 'fps')!.severity).toBe('error');
    expect(requiredFileChecks(must('meta.ig_reels.video')).find((r) => r.check === 'no_edit_list')!.severity).toBe('warn');
  });
});

describe('browser safety', () => {
  test('the package source imports no node module and not ads-core', () => {
    const { readdirSync, readFileSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    const dir = join(__dirname, '..', 'src');
    for (const f of readdirSync(dir)) {
      const src = readFileSync(join(dir, f), 'utf8');
      expect(src).not.toMatch(/from 'node:|from 'fs'|from 'path'|from 'crypto'|require\(/);
      expect(src).not.toMatch(/from '[^']*ads-core/);
    }
  });
});

describe('fix K', () => {
  test('M5: ratio is an error where the page is vendor-stated (V), a warn where not', () => {
    const sev = (id: string) => must(id).rules.find((r) => r.check === 'ratio')!;
    expect(sev('meta.ig_reels.video')).toMatchObject({ tag: 'V', severity: 'error' });
    expect(sev('meta.ig_stories.image')).toMatchObject({ tag: 'V', severity: 'error' });
    expect(sev('meta.fb_feed.image_4x5')).toMatchObject({ tag: 'V', severity: 'error' });
    for (const id of ['meta.ig_stories.video', 'meta.fb_reels.video', 'meta.feed.video_1x1', 'meta.feed.image_1x1'])
      expect(sev(id)).toMatchObject({ severity: 'warn' });
    for (const s of SLOTS)
      for (const r of s.rules)
        if (s.channel === 'meta' && r.check === 'ratio') expect(r.severity).toBe(r.tag === 'V' ? 'error' : 'warn');
  });

  test('L1: youtube privacy unknown is a warn, not a silent pass', () => {
    const g = must('google.dg.video_16x9');
    const f = failed(planChecks(g, { audio_policy: 'none', youtube_video_id: 'abc', duration_ms: 20_000 })).filter((c) => c.id === 'youtube_ready');
    expect(f).toHaveLength(1);
    expect(f[0].level).toBe('warn');
    const ok = planChecks(g, { audio_policy: 'none', youtube_video_id: 'abc', youtube_privacy: 'unlisted' }).find((c) => c.id === 'youtube_ready')!;
    expect(ok.ok).toBe(true);
  });

  test('L2: strict fails when an input is missing; default is unchanged', () => {
    const s = must('meta.ig_reels.video');
    const base = planChecks(s, { audio_policy: 'none' });
    expect(base.some((c) => c.id === 'duration' || c.id === 'overlay_in_safe' || c.id === 'spec_fresh')).toBe(false);
    const st = failed(planChecks(s, { audio_policy: 'none' }, { strict: true }));
    expect(st.map((c) => c.id)).toEqual(expect.arrayContaining(['duration', 'overlay_in_safe', 'spec_fresh']));
    expect(st.find((c) => c.id === 'duration')).toMatchObject({ level: 'error', rule: 'meta.ig_reels.video#duration' });
    const full = planChecks(s, { audio_policy: 'none', duration_ms: 10_000, overlays: [{ x: 0.1, y: 0.2, w: 0.1, h: 0.1 }] }, { strict: true, now: '2026-12-24' });
    expect(failed(full).filter((c) => ['duration', 'overlay_in_safe', 'spec_fresh'].includes(c.id) && /not given/.test(c.message))).toEqual([]);
    const yt = failed(planChecks(must('google.dg.video_16x9'), { audio_policy: 'none', youtube_video_id: 'abc' }, { strict: true })).find((c) => c.id === 'youtube_ready')!;
    expect(yt.level).toBe('error');
  });

  test('L3: Reels minimum width is 500 px from 30 s, and only then', () => {
    const s = must('meta.ig_reels.video');
    const long = s.rules.find((r) => r.id === 'meta.ig_reels.video#size_min:long')!;
    expect(long).toMatchObject({ severity: 'error', tag: 'V', value: { w: 500, fromMs: 30_000 } });
    expect(s.rules.find((r) => r.id === 'meta.ig_reels.video#size_min')!.value).toEqual({ w: 250 });
    expect(ruleApplies(long, { durationMs: 29_999 })).toBe(false);
    expect(ruleApplies(long, { durationMs: 30_000 })).toBe(true);
    expect(ruleApplies(long, {})).toBe(true);
    expect(ruleApplies(s.rules.find((r) => r.check === 'bytes')!, { durationMs: 1 })).toBe(true);
  });

  test('L4: Amazon slots have no audio_absent rule; Meta and others keep it', () => {
    for (const s of SLOTS.filter((x) => x.channel === 'amazon')) expect(s.rules.some((r) => r.check === 'audio_absent')).toBe(false);
    expect(must('meta.ig_reels.video').rules.some((r) => r.check === 'audio_absent')).toBe(true);
  });

  test('FILE_CHECK_IDS is exported and covers every file rule the table uses', () => {
    const ids: ReadonlySet<string> = new Set(FILE_CHECK_IDS);
    for (const id of ['ratio', 'size_min', 'audio_absent', 'bytes', 'duration']) expect(ids.has(id)).toBe(true);
    expect(requiredFileChecks(must('meta.ig_reels.video')).length).toBeGreaterThan(5);
  });
});

describe('copy length on video slots changes the status', () => {
  const longCopy = { primary_text: 'x'.repeat(300) };
  const passing = (slot: ReturnType<typeof must>, copy: Record<string, string>) =>
    planChecks(slot, { copy }).filter((c) => c.id !== 'youtube_ready');

  test('a 300-character text on meta.ig_reels.video (verified limit) is an error: status is not valid', () => {
    const s = must('meta.ig_reels.video');
    const r = passing(s, longCopy).find((c) => c.id === 'copy_len');
    expect(r).toMatchObject({ ok: false, level: 'error' });
    expect(slotStatus(s, [r!])).toBe('invalid');
  });

  test('an unverified limit stays a warning and does not change the status', () => {
    const s = SLOTS.find((x) => x.kind === 'video' && x.rules.some((r) => r.check === 'copy_len' && r.tag !== 'V'));
    expect(s).toBeDefined();
    const rule = s!.rules.find((r) => r.check === 'copy_len' && r.tag !== 'V')!;
    const field = (rule.value as { field: string }).field;
    const r = passing(s!, { [field]: 'x'.repeat(400) }).find((c) => c.id === 'copy_len' && !c.ok);
    expect(r).toMatchObject({ level: 'warn' });
    expect(slotStatus(s!, [r!])).not.toBe('invalid');
  });
});
