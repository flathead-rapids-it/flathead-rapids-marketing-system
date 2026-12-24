// The words of a variant (H1): copy length and characters, the required fields, overlay boxes against the safe zones, audio rights, duration.
// One function, called by every render job and by the copy-edit path, so a row's `checks` always include them.
// Pure except recheckCopy, which rewrites the rows a copy edit made stale.
import { planChecks, slotStatus, type Box, type CheckResult, type SlotSpec } from '@frys/ad-specs';
import { gateStatus } from '../creative-render/focus.js';

/** The master's copy lists (headlines, ...) under the field names the slot rules use (headline, ...). */
const FIELD_FROM: Record<string, string> = {
  headline: 'headlines', long_headline: 'long_headlines', description: 'descriptions', primary_text: 'primary_texts',
  caption: 'primary_texts', post_text: 'primary_texts', business_name: 'business_name', display_name: 'business_name', landing_url: 'landing_url',
};

export function copyFor(copy: any): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [field, key] of Object.entries(FIELD_FROM)) {
    const v = copy?.[key];
    if (typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string'))) out[field] = v;
  }
  return out;
}

export interface WordsExtra {
  /** Where each overlay was drawn, as fractions of this variant's frame. Left out: overlay_in_safe is not run. */
  overlayBoxes?: Box[];
  /** Length of a file measured by the caller. Render jobs leave it out: the file checks measure the file itself. */
  duration_ms?: number;
  /** Today, YYYY-MM-DD, for the spec_fresh warning. */
  now?: string;
}

/** Ids this function owns: a caller replaces these in a row's checks and keeps the rest (the file checks). */
export const WORD_CHECK_IDS: ReadonlySet<string> = new Set(['copy_len', 'copy_required', 'copy_chars', 'copy_lint', 'audio_rights', 'overlay_in_safe', 'spec_fresh']);

/**
 * youtube_ready is left out on purpose: the Google adapter uploads the video to YouTube itself, so a row can never "need upload" here.
 * `master` needs copy, overlays are given as boxes, audio_policy. Fails closed on audio (a missing policy is not 'none').
 */
export function checkVariantWords(slot: SlotSpec, master: { copy?: unknown; audio_policy?: string }, extra: WordsExtra = {}): CheckResult[] {
  return planChecks(
    slot,
    { copy: copyFor(master.copy), audio_policy: master.audio_policy, ...(extra.overlayBoxes ? { overlays: extra.overlayBoxes } : {}), ...(extra.duration_ms !== undefined ? { duration_ms: extra.duration_ms } : {}) },
    extra.now ? { now: extra.now } : {}
  ).filter((c) => c.id !== 'youtube_ready');
}

const today = () => new Date().toISOString().slice(0, 10);
export { today };

/** Statuses of a row that holds a finished file. Only these are re-judged by a copy edit. */
const FINISHED = new Set(['valid', 'valid_unverified', 'invalid', 'rendered']);

interface Q { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }

/**
 * A copy edit marks rows 'copy_changed'. Same pixels, new words: check the words again and write the new checks and status, never re-render.
 * The checks that look at the file or at the overlays stay as they were. A row with no finished file only loses its mark.
 */
export async function recheckCopy(db: Q, master: any, slot: SlotSpec): Promise<void> {
  const { rows } = await db.query(
    `SELECT id, status, checks, duration_ms FROM creative_variants WHERE master_id = $1 AND slot_id = $2 AND spec_hash = $3 AND media_version = $4 AND stale_reason = 'copy_changed'`,
    [master.id, slot.id, slot.spec_hash, master.media_version]
  );
  for (const r of rows) {
    const old: CheckResult[] = Array.isArray(r.checks) ? r.checks : [];
    let status: string = r.status;
    let checks = old;
    if (FINISHED.has(r.status)) {
      const measured = old.some((c) => c.id === 'duration' && c.rule); // a file check measured the length: do not count it twice
      const fresh = checkVariantWords(slot, master, { now: today(), ...(!measured && r.duration_ms != null ? { duration_ms: Number(r.duration_ms) } : {}) })
        .filter((c) => c.id !== 'overlay_in_safe'); // overlays did not change: the old overlay results stay
      checks = [...old.filter((c) => !WORD_CHECK_IDS.has(c.id) || c.id === 'overlay_in_safe'), ...fresh];
      status = gateStatus(slotStatus(slot, checks), checks);
    }
    await db.query(
      `UPDATE creative_variants SET copy_version = $2, stale_reason = NULL, status = $3, checks = $4::jsonb, updated_at = NOW() WHERE id = $1 AND stale_reason = 'copy_changed'`,
      [r.id, master.copy_version, status, JSON.stringify(checks)]
    );
  }
}
