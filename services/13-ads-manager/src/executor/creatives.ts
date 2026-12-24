// Creative upload inside the create job (slice U2). Each variant of an approved plan goes up as an inert, unattached object
// (U1 adapters: no ad, no ad set link, nothing can serve or spend). Rules, in order, for every variant:
//   1. checks that need no platform: file, consent and variant checks (assertUploadable), before the first platform call of the job;
//   2. the variant is read AGAIN right before its upload (consent can change between the approval and the upload);
//   3. uploadCreative runs through the session guard, so the ads flags, lane and daily budget are checked before EVERY call;
//   4. every platform object is written to ad_platform_refs the moment the adapter reports it (onRef), before the next call;
//   5. the object is read back and must be paused/unattached and match the variant.
// A retry calls the same adapter method again: the adapters find their objects by name and make nothing twice.
import { AdsError, assertUploadable, creativeUnitKey, type AdPlan, type AdsAdapter, type CreativeVariant, type PlatformRef, type UploadedCreative } from '@frys/ads-core';
import type { AccountRow } from '../core/killswitch-logic.js';
import type { ExecutorDeps } from './deps.js';
import { SYSTEM, creativesOnly } from './deps.js';
import type { Session } from './guard.js';
import { note } from './plans.js';
import { assertConsent, assertCreativesReady } from './preconditions.js';

const refuse = (code: string, message: string) => new AdsError('refused', message, { code });

const MIME: Record<string, string> = { mp4: 'video/mp4', mov: 'video/quicktime', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };

/** Reads one variant row as the adapter's CreativeVariant. Does not check consent or status: assertUploadable does. */
async function loadVariant(deps: ExecutorDeps, id: string): Promise<CreativeVariant> {
  let r: any;
  try {
    r = (await deps.db.query(
      `SELECT v.slot_id, v.spec_hash, v.status, v.storage_key, v.poster_key, v.width, v.height, v.duration_ms, v.size_bytes, v.copy_used, v.platform_refs, m.consent_state
         FROM creative_variants v JOIN creative_masters m ON m.id = v.master_id WHERE v.id = $1`, [id])).rows[0];
  } catch { throw refuse('creative_unchecked', 'creative files could not be read'); }
  if (!r) throw refuse('creative_missing', `creative variant ${id} does not exist`);
  const mime = MIME[String(r.storage_key ?? '').split('.').pop()?.toLowerCase() ?? ''];
  if (!mime) throw refuse('bad_variant_file', `creative variant ${id}: the file type is not one the platforms take`);
  const json = <T>(v: unknown, d: T): T => (v === null || v === undefined ? d : typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));
  const copy: Record<string, string> = {};
  for (const [k, v] of Object.entries(json<Record<string, unknown>>(r.copy_used, {}))) if (typeof v === 'string') copy[k] = v;
  const platform_refs: Record<string, string> = {};
  for (const [k, v] of Object.entries(json<Record<string, unknown>>(r.platform_refs, {}))) if (typeof v === 'string') platform_refs[k] = v;
  return {
    creative: id, slot: r.slot_id, spec_hash: r.spec_hash, status: r.status, consent_state: r.consent_state, media: mime.startsWith('video') ? 'video' : 'image',
    storage_key: r.storage_key, ...(r.poster_key ? { poster_key: r.poster_key } : {}), mime, size_bytes: Number(r.size_bytes), width: Number(r.width), height: Number(r.height),
    ...(r.duration_ms !== null && r.duration_ms !== undefined ? { duration_ms: Number(r.duration_ms) } : {}), copy, platform_refs,
  };
}

/**
 * Before the first platform call of the job: every variant must be uploadable and the executor must be able to read the files.
 * Returns false when the plan has nothing to upload or the adapter cannot upload (the job then carries on as before).
 */
export async function checkCreativesUploadable(deps: ExecutorDeps, adapter: AdsAdapter, plan: AdPlan, account: AccountRow): Promise<boolean> {
  const ids = plan.creative.asset_variant_ids;
  if (!ids.length) return false;
  if (!adapter.uploadCreative || !adapter.readBackCreative) return false;
  if (!deps.creativeIo) throw refuse('no_creative_io', 'the executor cannot read creative files yet (creativeIo is not wired)');
  const required = adapter.requiredSlots?.(plan);
  for (const id of ids) assertUploadable(plan, await loadVariant(deps, id), { account: { platform_account_id: account.platform_account_id, env: account.env } }, required);
  return true;
}

/** ad_platform_refs rows that this plan already holds for one creative: the YouTube video id must survive a crash. */
async function keptRefs(deps: ExecutorDeps, planId: string, unitKey: string): Promise<Record<string, string>> {
  const { rows } = await deps.db.query("SELECT platform_id FROM ad_platform_refs WHERE plan_id = $1 AND ref_type = 'creative' AND unit_key = $2 AND name LIKE 'YouTube %' AND state <> 'deleted' ORDER BY created_at LIMIT 1", [planId, unitKey]);
  return rows[0] ? { youtube_video_id: String(rows[0].platform_id) } : {};
}

export interface UploadReport { creative: string; slot: string; platform_id: string; newly_created: boolean; refs: number }

export async function uploadCreatives(
  deps: ExecutorDeps, adapter: AdsAdapter, session: Session, plan: AdPlan, credentials: Record<string, string>,
  recordRefs: (planId: string, refs: PlatformRef[]) => Promise<void>,
): Promise<UploadReport[]> {
  const io = deps.creativeIo!;
  const required = adapter.requiredSlots?.(plan);
  const out: UploadReport[] = [];
  for (const id of plan.creative.asset_variant_ids) {
    // Read again: consent, staleness and the file checks may have changed since the approval. Anything but clear and valid stops here.
    await assertConsent(deps, plan);
    await assertCreativesReady(deps, [id]);
    const base = await loadVariant(deps, id);
    const unit = creativeUnitKey(base);
    const variant: CreativeVariant = { ...base, platform_refs: { ...base.platform_refs, ...(await keptRefs(deps, plan.id, unit)) } };
    const ctx = session.ctx({
      credentials: { ...credentials, ...(await io.extraCredentials?.(plan, variant)) },
      readObject: creativesOnly(io.readObject), fetchBytes: io.fetchBytes,
      onRef: (ref: PlatformRef) => recordRefs(plan.id, [ref]),
    });
    assertUploadable(plan, variant, ctx, required);
    const up: UploadedCreative = await adapter.uploadCreative!(plan, variant, ctx as never);
    await recordRefs(plan.id, up.refs); // the same rows again: a no-op unless onRef was never called
    const stored = await adapter.readBackCreative!(up, session.ctx());
    const bad = [
      stored.status !== undefined && stored.status !== 'paused' ? `status is ${stored.status}, not paused` : '',
      stored.platform_id !== up.primary.platform_id ? 'platform id differs' : '',
      stored.media !== variant.media ? `media is ${stored.media}, not ${variant.media}` : '',
      stored.size_bytes !== undefined && stored.size_bytes !== variant.size_bytes ? `size ${stored.size_bytes} differs from the file` : '',
    ].filter(Boolean);
    if (bad.length) throw refuse('creative_read_back_mismatch', `creative ${id} read back wrong (objects are paused again now): ${bad.join('; ')}`);
    await note(deps.db, SYSTEM, 'creative_uploaded', plan.id, {
      creative: id, slot: variant.slot, spec_hash: variant.spec_hash, name: up.name, primary: up.primary.platform_id, refs: up.refs.map((r) => r.platform_id),
      platform_refs: up.platform_refs, newly_created: up.newly_created, cost_cents: 0,
    }, plan.platform);
    out.push({ creative: id, slot: variant.slot, platform_id: up.primary.platform_id, newly_created: up.newly_created, refs: up.refs.length });
  }
  return out;
}
