// Which ad sizes a plan needs, and whether its master creative has them all. Pure, so it tests in node.
// The server cannot check this (the sizes live in the Asset Studio database), so the editor holds Send for approval back.
import type { AdPlanRow, AdPlatform } from '../../../lib/ads-api';
import { approvalGate, pickVariant, type Master, type Variant } from '../../../components/creatives/model';
import { slotInfo } from '../../../components/creatives/slots';
import type { CreativesSource } from '../../../components/creatives/source';
import { PLATFORM_NAME, planProblems } from './plans';

type Needs = Pick<AdPlanRow, 'platform' | 'channels' | 'objective_type'>;

// shortcut: a copy of what the adapters answer to requiredSlots(plan) (services/13-ads-manager/src/adapters/{meta,google,x}/creative.ts).
// Upgrade: serve it from the ads API (one route calling the adapter) so the two cannot drift. A test below pins the copy to today's lists.
const META_BY_CHANNEL: Record<string, string[]> = {
  facebook: ['meta.fb_feed.image_4x5'],
  instagram: ['meta.ig_feed.image_4x5'],
  reels: ['meta.ig_reels.video'],
};
/** The editor has no channel picker yet, so a draft with no channels is read as "every channel the adapter builds". */
const META_ALL = Object.keys(META_BY_CHANNEL);

export function requiredSlotsFor(plan: Needs): string[] {
  const p: AdPlatform = plan.platform;
  if (p === 'meta_ads') {
    const channels = plan.channels.length ? plan.channels : META_ALL;
    return [...new Set(channels.flatMap((c) => META_BY_CHANNEL[c] ?? []))].sort();
  }
  if (p === 'google_ads') {
    const base = ['google.dg.image_191x100', 'google.dg.image_1x1', 'google.dg.logo_1x1'];
    return plan.objective_type === 'video_views' ? [...base, 'google.dg.video_16x9'] : base;
  }
  if (p === 'x_ads') return ['x.card.video_16x9'];
  return []; // TikTok and Amazon have no creative upload built yet
}

export type MasterState = { status: 'none' } | { status: 'loading' } | { status: 'error' } | { status: 'ready'; master: Master; variants: Variant[] };

export type SlotGate = { ok: boolean; reason: string; variantIds: string[] };

/** May this plan be sent for approval, as far as its creative goes? `reason` is one plain sentence for under the button. */
export function slotGate(required: readonly string[], state: MasterState, platformName: string): SlotGate {
  const no = (reason: string): SlotGate => ({ ok: false, reason, variantIds: [] });
  if (state.status === 'none') return no('Choose a master creative on step 1 first.');
  if (state.status === 'loading') return no('Checking the ad sizes of the master creative…');
  if (state.status === 'error') return no('The ad sizes could not be checked. Go back to step 1 and try again.');
  if (required.length === 0) return no(`No ad sizes are known for ${platformName} yet, so this plan cannot be sent for approval.`);
  const gate = approvalGate(required, state.variants, state.master);
  const variantIds = gate.ok ? required.flatMap((s) => { const v = pickVariant(s, state.variants, state.master).variant; return v ? [v.id] : []; }) : [];
  if (gate.ok) return { ok: true, reason: '', variantIds };
  const names = gate.missing.map((m) => `${slotInfo(m.slot_id)?.label ?? m.slot_id} (${m.status})`).join(', ');
  return no(`Not ready: ${names}. Every needed ad size must be Valid.`);
}

/** Text for a master in the picker. */
export const masterLabel = (m: Pick<Master, 'name' | 'kind' | 'media_version'>): string => `${m.name} (${m.kind}, version ${m.media_version})`;

/** Is "Send for approval" on for this plan? The editor's own rule: no plan problems, and a master creative whose needed sizes are all Valid. */
export async function canSend(plan: AdPlanRow, source: Pick<CreativesSource, 'get'>): Promise<boolean> {
  if (planProblems(plan).length > 0) return false;
  let state: MasterState = { status: 'none' };
  if (plan.master_creative_id) {
    try {
      const d = await source.get(plan.master_creative_id);
      state = d ? { status: 'ready', master: d.master, variants: d.variants } : { status: 'error' };
    } catch { state = { status: 'error' }; }
  }
  return slotGate(requiredSlotsFor(plan), state, PLATFORM_NAME[plan.platform]).ok;
}
