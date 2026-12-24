import { META_SLOTS } from './slots-meta.js';
import { OTHER_SLOTS } from './slots-other.js';
import type { Channel, SlotConfidence, SlotSpec, Tag } from './types.js';

/** Bump when the table changes in a way a reader should notice. spec_hash per slot is what marks variants stale. */
export const SPEC_VERSION = '1.0.0';

export const SLOTS: readonly SlotSpec[] = Object.freeze([...META_SLOTS, ...OTHER_SLOTS]);

const BY_ID = new Map(SLOTS.map((s) => [s.id, s]));

export function getSlot(id: string): SlotSpec | undefined {
  return BY_ID.get(id);
}

export function slotsFor(channel: Channel): SlotSpec[] {
  return SLOTS.filter((s) => s.channel === channel);
}

const WEAK: ReadonlySet<Tag> = new Set<Tag>(['S', 'U']);

/**
 * `verified` when every core rule is vendor-stated (V) or house.
 * `unverified` when any core rule is S or U: the slot can only reach `valid_unverified`.
 */
export function slotConfidence(slot: SlotSpec): SlotConfidence {
  return slot.rules.some((r) => r.core && WEAK.has(r.tag)) ? 'unverified' : 'verified';
}

/** Weakest tag among core rules, for display: U < S < V. house when there is none. */
export function slotTag(slot: SlotSpec): Tag {
  const core = slot.rules.filter((r) => r.core && r.tag !== 'house');
  if (core.some((r) => r.tag === 'U')) return 'U';
  if (core.some((r) => r.tag === 'S')) return 'S';
  return core.length ? 'V' : 'house';
}
