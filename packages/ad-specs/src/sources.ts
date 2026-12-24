import type { Source } from './types.js';

/** Date the vendor pages below were read (design 2026-12-24, spot-checked by the review the same day). */
export const READ_ON = '2026-12-24';

const B = 'https://www.facebook.com/business/ads-guide/update';
const GS = 'https://support.google.com/google-ads/answer';

/**
 * Every vendor page a rule can cite. The drift test hashes each page's text
 * (see test/drift.test.ts and sources.lock.json) and fails when a hash changes.
 * Pages that refuse plain fetches are recorded as unfetchable in the lock, with the reason.
 */
export const SOURCES: Record<string, Source> = {
  M1: { id: 'M1', url: `${B}/video/instagram-reels/traffic`, covers: 'Instagram Reels video' },
  M2: { id: 'M2', url: `${B}/video/instagram-story`, covers: 'Instagram Stories video' },
  M3: { id: 'M3', url: `${B}/video/instagram-feed/traffic`, covers: 'Instagram Feed video' },
  M4: { id: 'M4', url: `${B}/video/facebook-story`, covers: 'Facebook Stories video' },
  M5: { id: 'M5', url: `${B}/image/facebook-feed`, covers: 'Facebook Feed image' },
  M6: { id: 'M6', url: `${B}/image/instagram-feed/traffic`, covers: 'Instagram Feed image' },
  M7: { id: 'M7', url: `${B}/image/instagram-story`, covers: 'Instagram Stories image' },
  M8: { id: 'M8', url: `${B}/image/facebook-story`, covers: 'Facebook Stories image' },
  M9: { id: 'M9', url: `${B}/image/instagram-reels`, covers: 'Instagram Reels image' },
  G1: { id: 'G1', url: `${GS}/17091672?hl=en-GB`, covers: 'Demand Gen text, image and video asset table' },
  G2: { id: 'G2', url: `${GS}/12785615`, covers: 'Demand Gen asset sizes, formats, file sizes' },
  G3: { id: 'G3', url: `${GS}/17141078?hl=en-GB`, covers: 'Demand Gen video assets (must be on YouTube)' },
  G4: { id: 'G4', url: `${GS}/13547298?hl=en-GB`, covers: 'YouTube video spec' },
  T1: {
    id: 'T1',
    url: 'https://ads.tiktok.com/resources/help/article/tiktok-auction-in-feed-ads?lang=en-GB',
    covers: 'TikTok in-feed video, caption, profile image',
  },
  T2: {
    id: 'T2',
    url: 'https://ads.tiktok.com/business/en/blog/audio-library-royalty-free-music',
    covers: 'TikTok Commercial Music Library',
  },
  X1: { id: 'X1', url: 'https://docs.x.com/x-ads-api/creatives', covers: 'X card image and video ratios, promoted video upload' },
  X2: {
    id: 'X2',
    url: 'https://business.x.com/en/help/campaign-setup/creative-ad-specifications.html',
    covers: 'X creative specs (help page)',
    note: 'HTTP 403 from the research host; numbers from third parties',
  },
  A1: {
    id: 'A1',
    url: 'https://advertising.amazon.com/resources/ad-specs/dsp/video/online-video-ads',
    covers: 'Amazon DSP online video',
  },
};

export function sourceUrl(id: string): string | null {
  return id === 'house' ? null : (SOURCES[id]?.url ?? null);
}
