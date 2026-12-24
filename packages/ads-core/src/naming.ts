/**
 * Idempotency by name. Only TikTok Smart+ has a platform idempotency key, so every
 * object we make is named "<plan name> [fr:<short id>:<unit>]". After an 'unknown'
 * result or a crash, findByName() looks for that tag before anything is retried.
 */
import { createHash } from 'node:crypto';
import { geoHash } from './geo.js';
import { AdPlan, planShortId } from './plan.js';

const TAG = /\[fr:([0-9a-f]{8}):([a-z0-9]+)\]/;

/** Name with the tag always kept whole; the human part is cut to fit maxLen. */
export function buildAdName(plan: AdPlan, unitKey: string, maxLen = 100): string {
  if (!/^[a-z0-9]+$/.test(unitKey)) throw new RangeError('unit key must be lower-case alphanumeric');
  const tag = ` [fr:${planShortId(plan.id)}:${unitKey}]`;
  const room = Math.max(0, maxLen - tag.length);
  return `${plan.name.trim().slice(0, room).trimEnd()}${tag}`;
}

export function parseAdName(name: string): { plan_short_id: string; unit_key: string } | null {
  const m = TAG.exec(name);
  return m ? { plan_short_id: m[1], unit_key: m[2] } : null;
}

export const nameBelongsToPlan = (name: string, plan: AdPlan): boolean => parseAdName(name)?.plan_short_id === planShortId(plan.id);

/** Stable per (plan, version, geo, unit): the same replay gets the same key. */
export function idempotencyKey(plan: AdPlan, unitKey: string): string {
  return createHash('sha256').update(`${plan.id}|${plan.version}|${geoHash(plan.geo)}|${unitKey}`).digest('hex').slice(0, 40);
}
