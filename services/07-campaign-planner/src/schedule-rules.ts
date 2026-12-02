// Rules for a scheduled post time. Pure, so the portal and tests can lean on the same facts.
// The API takes exact moments (ISO text with Z or an offset). The portal turns Denver wall-clock
// time into one of those before it sends. Everything is stored and compared in UTC.

export const MIN_LEAD_MINUTES = 5;
export const MAX_LEAD_DAYS = 365;

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export type ScheduleParse =
  | { ok: true; times: Record<string, Date>; dryRun: boolean }
  | { ok: false; message: string };

/**
 * body = { times: { facebook: "2026-12-05T17:00:00Z", ... }, dry_run?: boolean }.
 * `times` must name exactly the campaign's target channels. dry_run is true unless it is exactly false.
 */
export function parseSchedule(body: any, targets: string[], now: Date = new Date()): ScheduleParse {
  const times = body?.times;
  if (!times || typeof times !== 'object' || Array.isArray(times)) return { ok: false, message: 'times must be an object with one time per channel' };
  if (body.dry_run !== undefined && typeof body.dry_run !== 'boolean') return { ok: false, message: 'dry_run must be true or false' };
  const keys = Object.keys(times).sort();
  if (keys.join(',') !== [...targets].sort().join(',')) {
    return { ok: false, message: `times must have exactly these channels: ${targets.join(', ')}` };
  }
  const earliest = now.getTime() + MIN_LEAD_MINUTES * 60_000;
  const latest = now.getTime() + MAX_LEAD_DAYS * 86_400_000;
  const out: Record<string, Date> = {};
  for (const channel of keys) {
    const raw = times[channel];
    if (typeof raw !== 'string' || !ISO_WITH_ZONE.test(raw) || Number.isNaN(Date.parse(raw))) {
      return { ok: false, message: `${channel}: time must look like 2026-12-05T17:00:00Z` };
    }
    // The timer has whole-second precision.
    const at = new Date(Math.floor(Date.parse(raw) / 1000) * 1000);
    if (at.getTime() < earliest) return { ok: false, message: `${channel}: time must be at least ${MIN_LEAD_MINUTES} minutes from now` };
    if (at.getTime() > latest) return { ok: false, message: `${channel}: time must be within ${MAX_LEAD_DAYS} days` };
    out[channel] = at;
  }
  return { ok: true, times: out, dryRun: body.dry_run !== false };
}

/**
 * A 'firing' row whose fire was cut off is 'unknown' after this long. A Reel is made by the Publisher in
 * the background (minutes), so a row marked result.reel_job waits longer. Used as a WHERE clause.
 */
export const STALE_FIRING_SQL = `state = 'firing' AND fired_at < NOW() - CASE WHEN result->>'reel_job' = 'true' THEN INTERVAL '30 minutes' ELSE INTERVAL '5 minutes' END`;

/** `at()` expression for EventBridge Scheduler, in UTC: at(2026-12-05T17:00:00). */
export const atExpression = (d: Date): string => `at(${d.toISOString().slice(0, 19)})`;
