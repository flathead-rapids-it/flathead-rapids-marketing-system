import { houseImageRules, houseVideoRules, lintRule, metaSafeZone, rule, slot, UNIVERSAL_SAFE_ZONE } from './build.js';
import type { Rule, SlotSpec, Tag } from './types.js';

/**
 * Meta (Facebook and Instagram) paid placements. Sources: M1..M9 (Meta Ads Guide pages).
 * Review 1.2: text lengths, safe zones and edit lists are vendor ADVICE ("should", "consider"),
 * so they are warn. Duration, minimum width, file size and the music ban are stated limits (error).
 * Reels duration is 15 MINUTES (not 15 s: that is a Stories split rule).
 */

const MB = 1024 * 1024;
const GB = 1024 * MB;

interface MetaVideo {
  id: string;
  placement: string;
  label: string;
  src: string;
  /** Tag of the page that states the limits. */
  tag: Tag;
  ratio: { w: number; h: number };
  size: { w: number; h: number };
  minW: number;
  /** Larger minimum width for videos of 30 s or longer (page states it). Rule carries `fromMs`. */
  minWLong?: number;
  durMs: [number, number];
  textMax?: number;
  safe: 'meta' | 'meta_unverified' | 'none';
  /** Reels ads must not contain licensed music (M1). */
  musicBan?: boolean;
  /** Page names the 1% tolerance and a ratio. */
  ratioStated: boolean;
  note?: string;
}

function metaVideo(m: MetaVideo): SlotSpec {
  const { id, src, tag } = m;
  const rules: Rule[] = [
    rule(id, 'ratio', m.ratioStated && tag === 'V' ? 'error' : 'warn', m.ratioStated ? tag : 'S', src, { ...m.ratio, tolerance: 0.01 }, {
      core: m.ratioStated && tag === 'V',
      note: m.ratioStated ? undefined : 'page states a 1% tolerance but names no ratio',
    }),
    rule(id, 'size_min', 'error', tag, src, { w: m.minW }, { core: true }),
    ...(m.minWLong !== undefined
      ? [
          rule(id, 'size_min', 'error', tag, src, { w: m.minWLong, fromMs: 30_000 }, {
            core: true,
            suffix: 'long',
            note: `applies to videos of 30 s or longer only (use ruleApplies); shorter videos need ${m.minW} px`,
          }),
        ]
      : []),
    rule(id, 'bytes', 'error', tag, src, { max: 4 * GB }, { core: true }),
    rule(id, 'duration', 'error', tag, src, { minMs: m.durMs[0], maxMs: m.durMs[1] }, { core: true, note: m.note }),
    rule(id, 'container', 'warn', tag, src, ['mp4', 'mov']),
    rule(id, 'codec', 'warn', tag, src, { video: ['h264'], audio: ['aac'] }),
    rule(id, 'audio', 'warn', tag, src, { codecs: ['aac'], minKbps: 128, minChannels: 2 }),
    rule(id, 'no_edit_list', 'warn', tag, src, true, {
      note: 'vendor says "should not contain"; warn until one real Meta upload shows a rejection',
    }),
    ...houseVideoRules(id, m.size),
    lintRule(id),
  ];
  if (m.textMax !== undefined)
    rules.push(rule(id, 'copy_len', tag === 'V' ? 'error' : 'warn', tag, src, { field: 'primary_text', max: m.textMax }, { field: 'primary_text' }));
  if (m.musicBan)
    rules.push(
      rule(id, 'audio_rights', 'error', tag, src, { allowed: ['none', 'owned'] }, {
        core: true,
        note: 'Reels ads must not contain licensed music; Reel music in the portal is a Meta catalog preview',
      }),
    );
  else rules.push(rule(id, 'audio_rights', 'error', 'house', 'house', { allowed: ['none', 'owned'] }));
  const zones =
    m.safe === 'none'
      ? []
      : [metaSafeZone('meta_ui_9x16', m.safe === 'meta' ? tag : 'S', src), UNIVERSAL_SAFE_ZONE];
  return slot({
    id,
    channel: 'meta',
    placement: m.placement,
    label: m.label,
    kind: 'video',
    ratio: m.ratio,
    size: m.size,
    profile: 'std30',
    rules,
    safe_zones: zones,
  });
}

interface MetaImage {
  id: string;
  placement: string;
  label: string;
  src: string;
  tag: Tag;
  ratio: { w: number; h: number };
  size: { w: number; h: number };
  minW: number;
  minH?: number;
  tolerance: number;
  textMax?: number;
  nineBySixteen?: boolean;
  note?: string;
}

function metaImage(m: MetaImage): SlotSpec {
  const { id, src, tag } = m;
  const rules: Rule[] = [
    rule(id, 'ratio', tag === 'V' ? 'error' : 'warn', tag, src, { ...m.ratio, tolerance: m.tolerance }, { core: tag === 'V' }),
    rule(id, 'size_min', 'error', tag, src, { w: m.minW, ...(m.minH ? { h: m.minH } : {}) }, { core: true, note: m.note }),
    rule(id, 'bytes', 'error', tag, src, { max: 30 * MB }, { core: true }),
    rule(id, 'container', 'warn', 'S', src, ['jpg', 'png'], { note: 'formats are not listed on the page read' }),
    ...houseImageRules(id, m.size),
    lintRule(id),
  ];
  if (m.textMax !== undefined)
    rules.push(rule(id, 'copy_len', tag === 'V' ? 'error' : 'warn', tag, src, { field: 'primary_text', max: m.textMax }, { field: 'primary_text' }));
  return slot({
    id,
    channel: 'meta',
    placement: m.placement,
    label: m.label,
    kind: 'image',
    ratio: m.ratio,
    size: m.size,
    profile: null,
    rules,
    safe_zones: m.nineBySixteen ? [UNIVERSAL_SAFE_ZONE] : [],
  });
}

const R9x16 = { w: 9, h: 16 };
const S1080x1920 = { w: 1080, h: 1920 };

export const META_SLOTS: SlotSpec[] = [
  // --- video --------------------------------------------------------------------------------
  metaVideo({
    id: 'meta.ig_reels.video',
    placement: 'Instagram Reels',
    label: 'Instagram Reels video 9:16',
    src: 'M1',
    tag: 'V',
    ratio: R9x16,
    size: S1080x1920,
    minW: 250,
    minWLong: 500,
    durMs: [0, 15 * 60_000],
    textMax: 44,
    safe: 'meta',
    musicBan: true,
    ratioStated: true,
    note: '0 s to 15 MINUTES (page M1). Width at least 250 px under 30 s, 500 px at 30 s or longer.',
  }),
  metaVideo({
    id: 'meta.ig_stories.video',
    placement: 'Instagram Stories',
    label: 'Instagram Stories video 9:16',
    src: 'M2',
    tag: 'V',
    ratio: R9x16,
    size: S1080x1920,
    minW: 250,
    durMs: [1_000, 60 * 60_000],
    textMax: 125,
    safe: 'meta',
    ratioStated: false,
    note: '1 s to 60 min. Over 15 s may be split into up to 3 cards.',
  }),
  metaVideo({
    id: 'meta.fb_stories.video',
    placement: 'Facebook Stories',
    label: 'Facebook Stories video 9:16',
    src: 'M4',
    tag: 'V',
    ratio: R9x16,
    size: S1080x1920,
    minW: 250,
    durMs: [1_000, 3 * 60_000],
    safe: 'meta',
    ratioStated: false,
    note: '1 s to 3 min. Over 15 s is split into cards.',
  }),
  metaVideo({
    id: 'meta.fb_reels.video',
    placement: 'Facebook Reels',
    label: 'Facebook Reels video 9:16 (unverified)',
    src: 'M1',
    tag: 'U',
    ratio: R9x16,
    size: S1080x1920,
    minW: 1080,
    durMs: [0, 15 * 60_000],
    textMax: 40,
    safe: 'meta_unverified',
    musicBan: true,
    ratioStated: true,
    note: 'Facebook Reels ad page was not readable (404). Numbers are from the Instagram Reels page and third parties.',
  }),
  metaVideo({
    id: 'meta.ig_feed.video_4x5',
    placement: 'Instagram Feed',
    label: 'Instagram Feed video 4:5',
    src: 'M3',
    tag: 'V',
    ratio: { w: 4, h: 5 },
    size: { w: 1080, h: 1350 },
    minW: 250,
    durMs: [1_000, 60 * 60_000],
    textMax: 125,
    safe: 'none',
    ratioStated: false,
    note: '1 s to 60 min. Page lists a 1% tolerance; 4:5 as recommended is secondary.',
  }),
  metaVideo({
    id: 'meta.fb_feed.video_4x5',
    placement: 'Facebook Feed',
    label: 'Facebook Feed video 4:5 (unverified)',
    src: 'M3',
    tag: 'U',
    ratio: { w: 4, h: 5 },
    size: { w: 1080, h: 1350 },
    minW: 250,
    durMs: [1_000, 240 * 60_000],
    textMax: 125,
    safe: 'none',
    ratioStated: true,
    note: 'Facebook Feed video page was truncated. Numbers come from the Instagram Feed page and the carousel page.',
  }),
  metaVideo({
    id: 'meta.feed.video_1x1',
    placement: 'Feed and carousel',
    label: 'Feed video 1:1 (unverified)',
    src: 'M3',
    tag: 'U',
    ratio: { w: 1, h: 1 },
    size: { w: 1080, h: 1080 },
    minW: 250,
    durMs: [1_000, 60 * 60_000],
    textMax: 125,
    safe: 'none',
    ratioStated: true,
    note: 'No page read states 1:1 video; inferred from the Feed pages.',
  }),
  // --- image --------------------------------------------------------------------------------
  metaImage({
    id: 'meta.fb_feed.image_4x5',
    placement: 'Facebook Feed',
    label: 'Facebook Feed image 4:5',
    src: 'M5',
    tag: 'V',
    ratio: { w: 4, h: 5 },
    size: { w: 1080, h: 1350 },
    minW: 600,
    minH: 750,
    tolerance: 0.03,
    note: 'min width 600; min height 750 at 4:5',
  }),
  metaImage({
    id: 'meta.ig_feed.image_4x5',
    placement: 'Instagram Feed',
    label: 'Instagram Feed image 4:5',
    src: 'M6',
    tag: 'V',
    ratio: { w: 4, h: 5 },
    size: { w: 1080, h: 1350 },
    minW: 500,
    tolerance: 0.01,
    note: 'ratio must be between 4:5 and 1.91:1',
  }),
  metaImage({
    id: 'meta.ig_stories.image',
    placement: 'Instagram Stories',
    label: 'Instagram Stories image 9:16',
    src: 'M7',
    tag: 'V',
    ratio: R9x16,
    size: S1080x1920,
    minW: 500,
    tolerance: 0.01,
    textMax: 125,
    nineBySixteen: true,
  }),
  metaImage({
    id: 'meta.fb_stories.image',
    placement: 'Facebook Stories',
    label: 'Facebook Stories image 9:16',
    src: 'M8',
    tag: 'V',
    ratio: R9x16,
    size: S1080x1920,
    minW: 500,
    tolerance: 0.01,
    nineBySixteen: true,
  }),
  metaImage({
    id: 'meta.ig_reels.image',
    placement: 'Instagram Reels',
    label: 'Instagram Reels image 9:16',
    src: 'M9',
    tag: 'V',
    ratio: R9x16,
    size: S1080x1920,
    minW: 500,
    tolerance: 0.01,
    textMax: 44,
    nineBySixteen: true,
  }),
  metaImage({
    id: 'meta.feed.image_1x1',
    placement: 'Feed and carousel',
    label: 'Feed image 1:1 (unverified)',
    src: 'M6',
    tag: 'S',
    ratio: { w: 1, h: 1 },
    size: { w: 1080, h: 1080 },
    minW: 500,
    tolerance: 0.01,
    note: 'derived: 1:1 sits inside the Instagram Feed range 4:5 to 1.91:1',
  }),
  metaImage({
    id: 'meta.feed.image_191x100',
    placement: 'Feed link image',
    label: 'Feed link image 1.91:1 (unverified)',
    src: 'M6',
    tag: 'S',
    ratio: { w: 191, h: 100 },
    size: { w: 1200, h: 628 },
    minW: 500,
    tolerance: 0.01,
    note: 'derived: 1.91:1 is the wide end of the Instagram Feed range',
  }),
];
