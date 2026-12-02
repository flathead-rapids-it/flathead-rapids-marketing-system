import { assemble } from './check.js';
import { planSlideshow } from './slideshow.js';
import { assertRequest, buildTimeline } from './timeline.js';
import { planVideo } from './video.js';
import { ENGINE_VERSION, type Plan, type PlanRequest } from './types.js';
import { canonical, sha256Hex } from './util.js';

/**
 * Plans a Reel. Pure: the same request always gives the same plan, byte for byte.
 * Throws PlanInputError when the request breaks the schema. Problems with the plan itself come back in
 * `warnings` and `errors`; any error blocks Render.
 */
export function plan(req: PlanRequest): Plan {
  assertRequest(req);
  const tl = buildTimeline(req);
  const planId = `sha256:${sha256Hex(canonical({ request: req, engine: ENGINE_VERSION }))}`;
  if (req.kind === 'slideshow') {
    const d = planSlideshow(req, tl);
    return assemble(req, tl, { clips: d.clips, speed_ramps: [], hits: d.hits, source: null }, d.warnings, d.errors, planId);
  }
  const d = planVideo(req, tl);
  return assemble(req, tl, { clips: d.clips, speed_ramps: d.ramps, hits: d.hits, source: d.source }, d.warnings, d.errors, planId);
}
