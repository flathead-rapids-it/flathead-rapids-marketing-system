/**
 * The ad slots the Creatives pages know about: label, size, kind and safe boxes.
 * A copy of the slot table in packages/ad-specs (the portal does not depend on that package yet).
 * test/creatives-fixtures.test.ts compares this list with the package, so a changed slot fails CI until this file is updated.
 * Rules, limits and hashes stay in the package and in each variant's own `checks`; nothing is judged from here.
 */
export type Channel = 'meta' | 'google' | 'tiktok' | 'x' | 'amazon';
export type SlotKind = 'video' | 'image' | 'logo' | 'text';
export type Box = { x: number; y: number; w: number; h: number };
export type SlotInfo = {
  id: string;
  channel: Channel;
  kind: SlotKind;
  label: string;
  w: number;
  h: number;
  ratio: [number, number];
  safe: Box[];
  exportOnly?: boolean;
  limitedSupply?: boolean;
  /** slotConfidence(slot) === 'unverified' in packages/ad-specs: the slot can only reach valid_unverified. */
  unverified?: boolean;
};

export const CHANNELS: ReadonlyArray<{ id: Channel; label: string }> = [
  { id: 'meta', label: 'Facebook and Instagram' },
  { id: 'google', label: 'Google' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'x', label: 'X' },
  { id: 'amazon', label: 'Amazon' },
];

export const SLOTS: readonly SlotInfo[] = [
  { id: 'meta.ig_reels.video', channel: 'meta', kind: 'video', label: "Instagram Reels video 9:16", w: 1080, h: 1920, ratio: [9, 16], safe: [{ x: 0.06, y: 0.14, w: 0.88, h: 0.51 }, { x: 0.06, y: 0.15, w: 0.76, h: 0.5 }] },
  { id: 'meta.ig_stories.video', channel: 'meta', kind: 'video', label: "Instagram Stories video 9:16", w: 1080, h: 1920, ratio: [9, 16], safe: [{ x: 0.06, y: 0.14, w: 0.88, h: 0.51 }, { x: 0.06, y: 0.15, w: 0.76, h: 0.5 }] },
  { id: 'meta.fb_stories.video', channel: 'meta', kind: 'video', label: "Facebook Stories video 9:16", w: 1080, h: 1920, ratio: [9, 16], safe: [{ x: 0.06, y: 0.14, w: 0.88, h: 0.51 }, { x: 0.06, y: 0.15, w: 0.76, h: 0.5 }] },
  { id: 'meta.fb_reels.video', channel: 'meta', kind: 'video', label: "Facebook Reels video 9:16 (unverified)", w: 1080, h: 1920, ratio: [9, 16], safe: [{ x: 0.06, y: 0.14, w: 0.88, h: 0.51 }, { x: 0.06, y: 0.15, w: 0.76, h: 0.5 }], unverified: true },
  { id: 'meta.ig_feed.video_4x5', channel: 'meta', kind: 'video', label: "Instagram Feed video 4:5", w: 1080, h: 1350, ratio: [4, 5], safe: [] },
  { id: 'meta.fb_feed.video_4x5', channel: 'meta', kind: 'video', label: "Facebook Feed video 4:5 (unverified)", w: 1080, h: 1350, ratio: [4, 5], safe: [], unverified: true },
  { id: 'meta.feed.video_1x1', channel: 'meta', kind: 'video', label: "Feed video 1:1 (unverified)", w: 1080, h: 1080, ratio: [1, 1], safe: [], unverified: true },
  { id: 'meta.fb_feed.image_4x5', channel: 'meta', kind: 'image', label: "Facebook Feed image 4:5", w: 1080, h: 1350, ratio: [4, 5], safe: [] },
  { id: 'meta.ig_feed.image_4x5', channel: 'meta', kind: 'image', label: "Instagram Feed image 4:5", w: 1080, h: 1350, ratio: [4, 5], safe: [] },
  { id: 'meta.ig_stories.image', channel: 'meta', kind: 'image', label: "Instagram Stories image 9:16", w: 1080, h: 1920, ratio: [9, 16], safe: [{ x: 0.06, y: 0.15, w: 0.76, h: 0.5 }] },
  { id: 'meta.fb_stories.image', channel: 'meta', kind: 'image', label: "Facebook Stories image 9:16", w: 1080, h: 1920, ratio: [9, 16], safe: [{ x: 0.06, y: 0.15, w: 0.76, h: 0.5 }] },
  { id: 'meta.ig_reels.image', channel: 'meta', kind: 'image', label: "Instagram Reels image 9:16", w: 1080, h: 1920, ratio: [9, 16], safe: [{ x: 0.06, y: 0.15, w: 0.76, h: 0.5 }] },
  { id: 'meta.feed.image_1x1', channel: 'meta', kind: 'image', label: "Feed image 1:1 (unverified)", w: 1080, h: 1080, ratio: [1, 1], safe: [], unverified: true },
  { id: 'meta.feed.image_191x100', channel: 'meta', kind: 'image', label: "Feed link image 1.91:1 (unverified)", w: 1200, h: 628, ratio: [191, 100], safe: [], unverified: true },
  { id: 'google.dg.video_16x9', channel: 'google', kind: 'video', label: "Demand Gen video 16:9", w: 1920, h: 1080, ratio: [16, 9], safe: [] },
  { id: 'google.dg.video_1x1', channel: 'google', kind: 'video', label: "Demand Gen video 1:1", w: 1080, h: 1080, ratio: [1, 1], safe: [] },
  { id: 'google.dg.video_4x5', channel: 'google', kind: 'video', label: "Demand Gen video 4:5", w: 1080, h: 1350, ratio: [4, 5], safe: [] },
  { id: 'google.dg.video_9x16', channel: 'google', kind: 'video', label: "Demand Gen video 9:16 (Shorts)", w: 1080, h: 1920, ratio: [9, 16], safe: [{ x: 0.06, y: 0.15, w: 0.76, h: 0.5 }] },
  { id: 'google.dg.image_191x100', channel: 'google', kind: 'image', label: "Demand Gen image 1.91:1", w: 1200, h: 628, ratio: [191, 100], safe: [] },
  { id: 'google.dg.image_1x1', channel: 'google', kind: 'image', label: "Demand Gen image 1:1", w: 1200, h: 1200, ratio: [1, 1], safe: [] },
  { id: 'google.dg.image_4x5', channel: 'google', kind: 'image', label: "Demand Gen image 4:5", w: 960, h: 1200, ratio: [4, 5], safe: [] },
  { id: 'google.dg.image_9x16', channel: 'google', kind: 'image', label: "Demand Gen image 9:16", w: 1080, h: 1920, ratio: [9, 16], safe: [{ x: 0.06, y: 0.15, w: 0.76, h: 0.5 }] },
  { id: 'google.dg.logo_1x1', channel: 'google', kind: 'logo', label: "Demand Gen logo 1:1", w: 1200, h: 1200, ratio: [1, 1], safe: [] },
  { id: 'google.dg.text', channel: 'google', kind: 'text', label: "Demand Gen text assets", w: 0, h: 0, ratio: [0, 0], safe: [] },
  { id: 'tiktok.in_feed.video_9x16', channel: 'tiktok', kind: 'video', label: "TikTok in-feed video 9:16", w: 1080, h: 1920, ratio: [9, 16], safe: [{ x: 0.06, y: 0.15, w: 0.76, h: 0.5 }] },
  { id: 'tiktok.in_feed.text', channel: 'tiktok', kind: 'text', label: "TikTok caption and display name", w: 0, h: 0, ratio: [0, 0], safe: [] },
  { id: 'tiktok.profile_image', channel: 'tiktok', kind: 'logo', label: "TikTok profile image 98x98", w: 98, h: 98, ratio: [1, 1], safe: [] },
  { id: 'x.card.video_16x9', channel: 'x', kind: 'video', label: "X card video 16:9", w: 1280, h: 720, ratio: [16, 9], safe: [] },
  { id: 'x.card.video_1x1', channel: 'x', kind: 'video', label: "X card video 1:1", w: 1080, h: 1080, ratio: [1, 1], safe: [] },
  { id: 'x.post.video_9x16', channel: 'x', kind: 'video', label: "X post video 9:16 (unverified)", w: 1080, h: 1920, ratio: [9, 16], safe: [{ x: 0.06, y: 0.15, w: 0.76, h: 0.5 }], unverified: true },
  { id: 'x.card.image_191x100', channel: 'x', kind: 'image', label: "X card image 1.91:1", w: 1200, h: 628, ratio: [191, 100], safe: [], unverified: true },
  { id: 'x.card.image_1x1', channel: 'x', kind: 'image', label: "X card image 1:1", w: 1200, h: 1200, ratio: [1, 1], safe: [], unverified: true },
  { id: 'x.post.text', channel: 'x', kind: 'text', label: "X post text", w: 0, h: 0, ratio: [0, 0], safe: [], unverified: true },
  { id: 'amazon.dsp_olv.video_16x9', channel: 'amazon', kind: 'video', label: "Amazon DSP video 16:9 (export only)", w: 1920, h: 1080, ratio: [16, 9], safe: [], exportOnly: true },
  { id: 'amazon.dsp_olv.video_9x16', channel: 'amazon', kind: 'video', label: "Amazon DSP video 9:16 (export only, limited supply)", w: 1080, h: 1920, ratio: [9, 16], safe: [{ x: 0.06, y: 0.15, w: 0.76, h: 0.5 }], exportOnly: true, limitedSupply: true },
];

const BY_ID = new Map(SLOTS.map((s) => [s.id, s]));
export const slotInfo = (id: string): SlotInfo | undefined => BY_ID.get(id);
export const channelLabel = (c: string): string => CHANNELS.find((x) => x.id === c)?.label ?? c;
