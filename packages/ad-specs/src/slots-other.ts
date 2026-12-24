import { houseImageRules, houseVideoRules, lintRule, rule, slot, UNIVERSAL_SAFE_ZONE } from './build.js';
import type { Rule, SlotSpec } from './types.js';

const KB = 1024;
const MB = 1024 * KB;
const NO_TEXT = { w: 0, h: 0 };

// =============================================================================================
// Google Demand Gen. Sources G1..G4. Demand Gen is asset based: the "variant set" is an asset set.
// Video must already be a YouTube video (G3: "You can't upload an offline video"), so the file
// formats below are NOT claimed for Google; the slot says what YouTube accepts only as secondary.
// =============================================================================================

function googleVideo(id: string, label: string, r: { w: number; h: number }, size: { w: number; h: number }, minRes: { w: number; h: number }): SlotSpec {
  const rules: Rule[] = [
    rule(id, 'ratio', 'error', 'V', 'G1', { ...r, tolerance: 0.005 }, { core: true, note: 'Demand Gen video ratios: 16:9, 1:1, 4:5, 9:16' }),
    rule(id, 'size_min', 'warn', 'V', 'G3', minRes, { note: '1080p recommended; minimum 720p (1280x720, 720x1280, 480x480)' }),
    rule(id, 'duration', 'error', 'V', 'G3', { minMs: 5_000 }, { core: true, note: 'minimum 5 s' }),
    rule(id, 'duration', 'warn', 'V', 'G3', { minMs: 10_000 }, { suffix: 'instream', note: 'under 10 s will not serve on YouTube In-Stream' }),
    rule(id, 'duration', 'warn', 'V', 'G1', { minMs: 10_000, maxMs: 60_000 }, { suffix: 'recommended', note: 'recommended 10 to 60 s' }),
    rule(id, 'container', 'warn', 'S', 'G4', ['mp4'], { note: 'the file goes to YouTube; we claim only what YouTube accepts, not Google Ads' }),
    rule(id, 'codec', 'warn', 'house', 'house', { video: ['h264'], audio: ['aac'] }),
    rule(id, 'youtube_ready', 'error', 'V', 'G3', { privacy: ['public', 'unlisted'] }, { core: true, note: 'video must be on YouTube first; unlisted is allowed' }),
    rule(id, 'audio_rights', 'error', 'house', 'house', { allowed: ['none', 'owned'] }),
    ...houseVideoRules(id, size),
  ];
  return slot({
    id,
    channel: 'google',
    placement: 'Demand Gen video',
    label,
    kind: 'video',
    ratio: r,
    size,
    profile: 'std30',
    rules,
    safe_zones: r.w === 9 ? [UNIVERSAL_SAFE_ZONE] : [],
  });
}

function googleImage(id: string, label: string, r: { w: number; h: number }, size: { w: number; h: number }, min: { w: number; h: number }): SlotSpec {
  return slot({
    id,
    channel: 'google',
    placement: 'Demand Gen image',
    label,
    kind: 'image',
    ratio: r,
    size,
    profile: null,
    rules: [
      rule(id, 'ratio', 'error', 'V', 'G2', { ...r, tolerance: 0.005 }, { core: true }),
      rule(id, 'size_min', 'error', 'V', 'G2', min, { core: true }),
      rule(id, 'bytes', 'error', 'V', 'G2', { max: 5 * MB }, { core: true }),
      rule(id, 'container', 'error', 'V', 'G2', ['jpg', 'png'], { core: true }),
      ...houseImageRules(id, size),
    ],
    safe_zones: r.w === 9 ? [UNIVERSAL_SAFE_ZONE] : [],
  });
}

const googleTextId = 'google.dg.text';
const GOOGLE_TEXT = slot({
  id: googleTextId,
  channel: 'google',
  placement: 'Demand Gen text',
  label: 'Demand Gen text assets',
  kind: 'text',
  ratio: NO_TEXT,
  size: NO_TEXT,
  profile: null,
  rules: [
    rule(googleTextId, 'copy_len', 'error', 'V', 'G1', { field: 'business_name', max: 25 }, { field: 'business_name', core: true }),
    rule(googleTextId, 'copy_len', 'error', 'V', 'G1', { field: 'headline', max: 40, maxItems: 5 }, { field: 'headline', core: true }),
    rule(googleTextId, 'copy_len', 'error', 'V', 'G1', { field: 'long_headline', max: 90, maxItems: 5 }, { field: 'long_headline', core: true }),
    rule(googleTextId, 'copy_len', 'error', 'V', 'G1', { field: 'description', max: 90, maxItems: 5 }, { field: 'description', core: true }),
    rule(googleTextId, 'copy_len', 'error', 'V', 'G1', { field: 'landing_url', max: 2048 }, { field: 'landing_url', core: true }),
    rule(googleTextId, 'copy_required', 'error', 'V', 'G1', { fields: ['business_name', 'headline', 'landing_url'], oneHeadlineMax: 30 }, {
      core: true,
      note: 'at least one headline of 30 characters or fewer, or Ad Strength is Incomplete and it cannot serve on Display',
    }),
    lintRule(googleTextId),
  ],
  safe_zones: [],
});

const GLOGO = 'google.dg.logo_1x1';

// =============================================================================================
// TikTok. Sources T1, T2. Caption "100 characters" is secondary; the 4-line, no-link rule is stated.
// =============================================================================================

const TT = 'tiktok.in_feed.video_9x16';
const TT_VIDEO = slot({
  id: TT,
  channel: 'tiktok',
  placement: 'In-feed video',
  label: 'TikTok in-feed video 9:16',
  kind: 'video',
  ratio: { w: 9, h: 16 },
  size: { w: 1080, h: 1920 },
  profile: 'std30',
  rules: [
    rule(TT, 'ratio', 'warn', 'V', 'T1', { w: 9, h: 16, tolerance: 0.005 }, { core: true, note: '9:16 recommended; 16:9 and 1:1 also accepted' }),
    rule(TT, 'size_min', 'error', 'V', 'T1', { w: 540, h: 960 }, { core: true }),
    rule(TT, 'container', 'error', 'V', 'T1', ['mp4', 'mov', 'mpeg', '3gp', 'avi'], { core: true }),
    rule(TT, 'duration', 'error', 'V', 'T1', { maxMs: 10 * 60_000 }, { core: true, note: 'up to 10 min (not Spark)' }),
    rule(TT, 'bytes', 'error', 'V', 'T1', { max: 500 * MB }, { core: true }),
    rule(TT, 'bitrate', 'error', 'V', 'T1', { minKbps: 516 }, { core: true, note: 'a still-photo Reel at CRF 21 can fall under this' }),
    rule(TT, 'audio_rights', 'error', 'S', 'T2', { allowed: ['none', 'owned'] }, { note: 'general library music is non-commercial (snippets); Commercial Music Library or owned only' }),
    ...houseVideoRules(TT, { w: 1080, h: 1920 }),
  ],
  safe_zones: [UNIVERSAL_SAFE_ZONE],
});

const TTT = 'tiktok.in_feed.text';
const TT_TEXT = slot({
  id: TTT,
  channel: 'tiktok',
  placement: 'In-feed text',
  label: 'TikTok caption and display name',
  kind: 'text',
  ratio: NO_TEXT,
  size: NO_TEXT,
  profile: null,
  rules: [
    rule(TTT, 'copy_chars', 'error', 'V', 'T1', { field: 'caption', forbid: ['url', '@', '#'], unlessSpark: true, maxLines: 4 }, {
      field: 'caption',
      core: true,
      note: 'no links, @ or hashtags; 4 lines. Spark Ads take the caption from the organic post, so this does not apply to them.',
    }),
    rule(TTT, 'copy_len', 'warn', 'S', 'T1', { field: 'caption', max: 100, unlessSpark: true }, { field: 'caption', note: '100 characters is from snippets, not the page read' }),
    rule(TTT, 'copy_len', 'error', 'V', 'T1', { field: 'display_name', max: 20 }, { field: 'display_name', core: true, note: '1 line, 20 characters (10 for CJK; CJK is not checked)' }),
    lintRule(TTT),
  ],
  safe_zones: [],
});

const TTP = 'tiktok.profile_image';
const TT_PROFILE = slot({
  id: TTP,
  channel: 'tiktok',
  placement: 'Profile image',
  label: 'TikTok profile image 98x98',
  kind: 'logo',
  ratio: { w: 1, h: 1 },
  size: { w: 98, h: 98 },
  profile: null,
  rules: [
    rule(TTP, 'ratio', 'error', 'V', 'T1', { w: 1, h: 1, tolerance: 0 }, { core: true }),
    rule(TTP, 'size_exact', 'error', 'V', 'T1', { w: 98, h: 98 }, { core: true, note: 'key element inside the centre 66x66' }),
    rule(TTP, 'bytes', 'error', 'V', 'T1', { max: 50 * KB }, { core: true, note: 'under 50 KB' }),
    rule(TTP, 'container', 'error', 'V', 'T1', ['jpg', 'png'], { core: true }),
  ],
  safe_zones: [],
});

// =============================================================================================
// X. Source X1 (Ads API docs, readable). X2 (help page) is blocked (403): numbers from it are S.
// Build to 2:20 and under 500 MB so both the help page and the API accept.
// =============================================================================================

function xVideo(id: string, label: string, r: { w: number; h: number }, size: { w: number; h: number }, stated: boolean): SlotSpec {
  const tag = stated ? 'V' : 'S';
  const src = stated ? 'X1' : 'X2';
  const rules: Rule[] = [
    rule(id, 'ratio', stated ? 'error' : 'warn', tag, src, { ...r, tolerance: 0.005 }, { core: true, note: stated ? undefined : 'vertical video ads: third party citing X; 720x1280 to 1080x1920' }),
    rule(id, 'container', 'error', 'V', 'X1', ['mp4', 'mov']),
    rule(id, 'duration', 'error', 'V', 'X1', { maxMs: 20 * 60_000 }, { note: 'API default 20 min and 512 MB; 6 h and 16 GB for Premium or verified' }),
    rule(id, 'bytes', 'error', 'V', 'X1', { max: 512 * MB }),
    rule(id, 'duration', 'warn', 'house', 'house', { maxMs: 140_000 }, { suffix: 'build_to', note: 'X help page says 2:20; build to it so both limits pass' }),
    rule(id, 'bytes', 'warn', 'house', 'house', { max: 500 * MB }, { suffix: 'build_to' }),
    rule(id, 'audio_rights', 'error', 'house', 'house', { allowed: ['none', 'owned'] }, { note: 'no X music licence found; treat as silent or owned' }),
    ...houseVideoRules(id, size),
  ];
  if (!stated) rules.push(rule(id, 'size_min', 'warn', 'S', 'X2', { w: 720, h: 1280 }, { core: true }));
  return slot({
    id,
    channel: 'x',
    placement: stated ? 'Card video' : 'Post video',
    label,
    kind: 'video',
    ratio: r,
    size,
    profile: 'std30',
    rules,
    safe_zones: r.w === 9 ? [UNIVERSAL_SAFE_ZONE] : [],
  });
}

function xImage(id: string, label: string, r: { w: number; h: number }, size: { w: number; h: number }): SlotSpec {
  return slot({
    id,
    channel: 'x',
    placement: 'Card image',
    label,
    kind: 'image',
    ratio: r,
    size,
    profile: null,
    rules: [
      rule(id, 'ratio', 'error', 'V', 'X1', { ...r, tolerance: 0.005 }, { core: true, note: 'Website and App cards: 1:1 and 1.91:1' }),
      rule(id, 'bytes', 'error', 'S', 'X1', { max: 3 * MB }, { core: true, note: 'second reader could not re-find "3 MB" on the page' }),
      rule(id, 'size_min', 'error', 'S', 'X1', { w: 800 }, { core: true, note: 'second reader could not re-find "800 px" on the page' }),
      rule(id, 'container', 'error', 'V', 'X1', ['jpg', 'png', 'bmp']),
      ...houseImageRules(id, size),
    ],
    safe_zones: [],
  });
}

const XT = 'x.post.text';
const X_TEXT = slot({
  id: XT,
  channel: 'x',
  placement: 'Post text',
  label: 'X post text',
  kind: 'text',
  ratio: NO_TEXT,
  size: NO_TEXT,
  profile: null,
  rules: [
    rule(XT, 'copy_len', 'warn', 'S', 'X2', { field: 'post_text', max: 280, linkWeight: 23 }, { field: 'post_text', core: true, note: 'a link counts as 23 characters' }),
    lintRule(XT),
  ],
  safe_zones: [],
});

// =============================================================================================
// Amazon DSP online video. Source A1. Export only: files exist, nothing is pushed.
// Values below are for SITE-SERVED ads; third-party served is looser (128 kbps, 2 Mbps, 640x360).
// Page A2 (video ads on Amazon) is NOT applied to DSP (review 1.2 f).
// =============================================================================================

function amazonVideo(id: string, label: string, r: { w: number; h: number }, size: { w: number; h: number }, limited: boolean): SlotSpec {
  return slot({
    id,
    channel: 'amazon',
    placement: 'DSP online video',
    label,
    kind: 'video',
    ratio: r,
    size,
    profile: 'amazon2997',
    export_only: true,
    ...(limited ? { limited_supply: true } : {}),
    rules: [
      rule(id, 'ratio', 'error', 'V', 'A1', { ...r, tolerance: 0.005 }, { core: true, note: limited ? '9:16 only on Twitch and Amazon Publisher Direct' : undefined }),
      rule(id, 'size_min', 'error', 'V', 'A1', size, { core: true, note: 'site-served minimum frame' }),
      rule(id, 'duration', 'error', 'V', 'A1', { minMs: 6_000, maxMs: 120_000 }, { core: true, note: 'best at exactly 6, 15, 20, 30 or 60 s' }),
      rule(id, 'bytes', 'error', 'V', 'A1', { max: 500 * MB }, { core: true, note: 'site-served' }),
      rule(id, 'fps', 'error', 'V', 'A1', { allowed: [23.976, 24, 25, 29.97], constant: true }, { core: true, note: 'our 30 fps Reel encode fails this' }),
      rule(id, 'bitrate', 'error', 'V', 'A1', { minKbps: 4000 }, { core: true, note: 'site-served minimum 4 Mbps (third-party 2 Mbps); 8 Mbps recommended' }),
      rule(id, 'audio', 'error', 'V', 'A1', { codecs: ['aac'], minKbps: 192, sampleRatesHz: [44100, 48000], minChannels: 2 }, { core: true, note: 'site-served 192 kbps (third-party 128)' }),
      rule(id, 'codec', 'error', 'V', 'A1', { video: ['h264', 'mpeg2', 'mpeg4'], audio: ['aac'] }),
      rule(id, 'audio_rights', 'error', 'house', 'house', { allowed: ['none', 'owned'] }),
      // Amazon needs an AAC track (the audio rule above), so the house "no audio" rule would always fail here.
      ...houseVideoRules(id, size).filter((x) => x.check !== 'audio_absent'),
    ],
    safe_zones: r.w === 9 ? [UNIVERSAL_SAFE_ZONE] : [],
  });
}

export const OTHER_SLOTS: SlotSpec[] = [
  // Google
  googleVideo('google.dg.video_16x9', 'Demand Gen video 16:9', { w: 16, h: 9 }, { w: 1920, h: 1080 }, { w: 1280, h: 720 }),
  googleVideo('google.dg.video_1x1', 'Demand Gen video 1:1', { w: 1, h: 1 }, { w: 1080, h: 1080 }, { w: 480, h: 480 }),
  googleVideo('google.dg.video_4x5', 'Demand Gen video 4:5', { w: 4, h: 5 }, { w: 1080, h: 1350 }, { w: 480, h: 600 }),
  googleVideo('google.dg.video_9x16', 'Demand Gen video 9:16 (Shorts)', { w: 9, h: 16 }, { w: 1080, h: 1920 }, { w: 720, h: 1280 }),
  googleImage('google.dg.image_191x100', 'Demand Gen image 1.91:1', { w: 191, h: 100 }, { w: 1200, h: 628 }, { w: 600, h: 314 }),
  googleImage('google.dg.image_1x1', 'Demand Gen image 1:1', { w: 1, h: 1 }, { w: 1200, h: 1200 }, { w: 300, h: 300 }),
  googleImage('google.dg.image_4x5', 'Demand Gen image 4:5', { w: 4, h: 5 }, { w: 960, h: 1200 }, { w: 480, h: 600 }),
  googleImage('google.dg.image_9x16', 'Demand Gen image 9:16', { w: 9, h: 16 }, { w: 1080, h: 1920 }, { w: 600, h: 1067 }),
  slot({
    id: GLOGO,
    channel: 'google',
    placement: 'Demand Gen logo',
    label: 'Demand Gen logo 1:1',
    kind: 'logo',
    ratio: { w: 1, h: 1 },
    size: { w: 1200, h: 1200 },
    profile: null,
    rules: [
      rule(GLOGO, 'ratio', 'error', 'V', 'G1', { w: 1, h: 1, tolerance: 0.005 }, { core: true }),
      // Review 1.1 #10: the video page table says 128, its body and the image page say 144. Use 144.
      rule(GLOGO, 'size_min', 'error', 'V', 'G2', { w: 144, h: 144 }, { core: true, note: 'one page table says 128; its text and the image page say 144. We use 144.' }),
      rule(GLOGO, 'bytes', 'error', 'V', 'G2', { max: 150 * KB }, { core: true }),
      rule(GLOGO, 'container', 'error', 'V', 'G2', ['jpg', 'png'], { core: true }),
      ...houseImageRules(GLOGO, { w: 1200, h: 1200 }),
    ],
    safe_zones: [],
  }),
  GOOGLE_TEXT,
  // TikTok
  TT_VIDEO,
  TT_TEXT,
  TT_PROFILE,
  // X
  xVideo('x.card.video_16x9', 'X card video 16:9', { w: 16, h: 9 }, { w: 1280, h: 720 }, true),
  xVideo('x.card.video_1x1', 'X card video 1:1', { w: 1, h: 1 }, { w: 1080, h: 1080 }, true),
  xVideo('x.post.video_9x16', 'X post video 9:16 (unverified)', { w: 9, h: 16 }, { w: 1080, h: 1920 }, false),
  xImage('x.card.image_191x100', 'X card image 1.91:1', { w: 191, h: 100 }, { w: 1200, h: 628 }),
  xImage('x.card.image_1x1', 'X card image 1:1', { w: 1, h: 1 }, { w: 1200, h: 1200 }),
  X_TEXT,
  // Amazon
  amazonVideo('amazon.dsp_olv.video_16x9', 'Amazon DSP video 16:9 (export only)', { w: 16, h: 9 }, { w: 1920, h: 1080 }, false),
  amazonVideo('amazon.dsp_olv.video_9x16', 'Amazon DSP video 9:16 (export only, limited supply)', { w: 9, h: 16 }, { w: 1080, h: 1920 }, true),
];

