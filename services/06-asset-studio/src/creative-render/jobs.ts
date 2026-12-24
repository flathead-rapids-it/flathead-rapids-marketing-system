// Which render job a slot needs. Names only (no handler code), so the web API can import it cheaply.
// V2 (images) adds one line here: `image: 'image_variant', logo: 'image_variant'`. The handler goes in dispatch.ts.
import type { SlotKind } from '@frys/ad-specs';

export const JOB_BY_SLOT_KIND: Partial<Record<SlotKind, string>> = {
  video: 'video_variant',
  image: 'image_variant',
  logo: 'image_variant',
};

/** The job name for a slot kind, or null when no renderer exists yet (the row stays 'pending' and is not queued). */
export const jobForSlotKind = (kind: SlotKind): string | null => JOB_BY_SLOT_KIND[kind] ?? null;

/** EventBridge detail-type that carries a render job. */
export const CREATIVE_EVENT = 'studio.creative.requested';
