// POST /reels with a beat plan: `{ kind, spec?, beat: { request, plan } }`.
// The server re-runs the plan check (a trust boundary: the plan comes from the browser) and stores only the checked plan.
// The render then uses the beat builders (cuts on beats, speed ramps) instead of the plain reel-spec/1 builders.
import { check, PlanInputError, type Plan } from '@frys/reel-plan';
import { FPS, MAX_REEL_MS, MIN_REEL_MS, checkCrops, checkReelRequest, type BeatInfo, type ReelSpec } from './reel-args.js';
import { slideshowFromPlan } from './reel-timeline.js';
import { videoFromPlan } from './reel-ramp.js';
import { checkOverlays } from './reel-overlays-check.js';
import type { Overlay } from '@frys/reel-plan';
import { checkLooks } from './reel-looks.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BeatChecked = { ok: true; value: ReelSpec; durationMs: number; overlays?: Overlay[] } | { ok: false; status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): BeatChecked => ({ ok: false, status, code, message });

export function checkBeatRequest(body: any): BeatChecked {
  const kind = body?.kind;
  if (kind !== 'slideshow' && kind !== 'video') return fail(400, 'BAD_REQUEST', 'kind must be video or slideshow');
  if (!body.beat || typeof body.beat !== 'object') return fail(400, 'BAD_REQUEST', 'beat must hold a request and a plan');
  let plan: Plan;
  try {
    plan = check(body.beat.request, body.beat.plan);
  } catch (err) {
    if (err instanceof PlanInputError) return fail(400, 'INVALID_INPUT', err.message);
    throw err;
  }
  if (plan.kind !== kind) return fail(422, 'PLAN_MISMATCH', `The plan is a ${plan.kind} plan but the Reel is a ${kind} Reel`);
  if (plan.errors.length) return fail(422, 'PLAN_HAS_ERRORS', plan.errors[0].message);
  const bpm = Number(body.beat.request?.grid?.bpm);
  if (!(bpm >= 30 && bpm <= 300)) return fail(400, 'BAD_REQUEST', 'The beat grid needs a tempo of 30 to 300 BPM');
  const beat: BeatInfo = { plan, beat_ms: Math.round(60_000 / bpm) };
  const durationMs = Math.round((plan.total_frames * 1000) / FPS);

  if (kind === 'slideshow') {
    const s = slideshowFromPlan(plan);
    if (!s.ok) return fail(422, 'PLAN_UNUSABLE', s.message);
    if (s.value.clips.some((c) => !UUID.test(c.variant_id))) return fail(400, 'BAD_REQUEST', 'Each clip needs a photo id');
    const photos = s.value.clips.map((c) => ({ variant_id: c.variant_id, ms: Math.round(((c.end_frame - c.start_frame) * 1000) / FPS) }));
    const cc = checkCrops(body.crops ?? body.spec?.crops, photos.map((p) => p.variant_id));
    if ('error' in cc) return fail(400, 'BAD_REQUEST', cc.error);
    return { ok: true, durationMs, value: { kind, spec: { photos, motion: 'still', fade_ms: 0, beat, ...cc } } };
  }
  // Video: the asset and the crop come from `spec`; the trim and the speed come from the plan.
  // shortcut: reuses checkReelRequest for the asset id and the 9:16 crop with a dummy 3 s trim; fold into one checker if a third caller appears.
  const base = checkReelRequest({ kind, spec: { ...body.spec, start_ms: 0, end_ms: MIN_REEL_MS } });
  if (!base.ok || base.value.kind !== 'video') return fail(400, 'BAD_REQUEST', base.ok ? 'spec is required' : base.message);
  const { asset_id, crop } = base.value.spec;
  const v = videoFromPlan(plan, crop);
  if (!v.ok) return fail(422, 'PLAN_UNUSABLE', v.message);
  if (durationMs < MIN_REEL_MS || durationMs > MAX_REEL_MS) return fail(422, 'PLAN_UNUSABLE', 'A Reel must be 3 to 90 seconds');
  const src = plan.source!;
  return { ok: true, durationMs, value: { kind, spec: { asset_id, start_ms: src.src_start_ms, end_ms: src.src_start_ms + Math.ceil(src.source_used_ms), crop, beat } } };
}

/** A request with `beat` carries a beat plan (cuts on beats, speed ramps); without it the plain reel-spec/1 is used. */
export function checkAnyReelRequest(body: any): BeatChecked {
  const c = body?.beat !== undefined ? checkBeatRequest(body) : (() => { const r = checkReelRequest(body); return r.ok ? r : fail(400, 'BAD_REQUEST', r.message); })();
  if (!c.ok) return c;
  // Overlays ride beside the spec, outside the plan. Shape and limits are checked here; the route still checks that each logo is an active Library image (checkLogosActive).
  const o = checkOverlays(body.overlays, c.durationMs);
  if (!o.ok) return fail(400, 'BAD_OVERLAYS', o.message);
  // The look rides beside the spec too: known names only, photo ids from this Reel only.
  const keep = c.value.kind === 'slideshow' ? c.value.spec.photos.map((p) => p.variant_id) : [];
  const lk = checkLooks(body.look ?? body.spec?.look, body.looks ?? body.spec?.looks, keep);
  if ('error' in lk) return fail(400, 'BAD_LOOK', lk.error);
  // Stored in the spec (beside crops), outside the plan.
  const spec = { ...c.value.spec, ...lk, ...(o.value.length ? { overlays: o.value } : {}) };
  return o.value.length || lk.look || lk.looks ? { ...c, value: { ...c.value, spec } as ReelSpec, ...(o.value.length ? { overlays: o.value } : {}) } : c;
}
