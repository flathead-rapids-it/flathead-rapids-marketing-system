// Times for scheduled sends. A person types a local time in the club's zone (America/Denver unless mail_settings.timezone says
// otherwise) or sends a full ISO time with Z or an offset. The service stores UTC and always shows both.
import { now } from './clock.js';
import { badRequest } from './errors.js';

/** The sweeper runs every 5 minutes, so a send may start up to 5 minutes after its time. Nothing earlier than 10 minutes ahead is accepted. */
export const MIN_LEAD_MIN = 10;
export const MAX_AHEAD_DAYS = 120;
/** A scheduled send that was not started within this long after its time (switch off, kill switch, outage) is NOT started late. It goes back to draft. */
export const GRACE_MIN = 60;

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const WITH_ZONE = /(Z|[+-]\d{2}:?\d{2})$/i;

/** Minutes the zone is ahead of UTC at this instant. */
function offsetMs(zone: string, at: number): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(at / 1000) * 1000;
}

/** "2026-12-20T09:30" in a zone to the UTC instant. Refuses a time that does not exist (the hour skipped when clocks move forward). */
export function zonedToUtc(local: string, zone: string): Date {
  const m = LOCAL.exec(local.trim());
  if (!m) throw badRequest('scheduled_at must look like 2026-12-20T09:30 (club time) or 2026-12-20T16:30:00Z');
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  let utc = wall - offsetMs(zone, wall);
  utc = wall - offsetMs(zone, utc); // the offset at the answer, which differs from the guess around a clock change
  if (utc + offsetMs(zone, utc) !== wall) throw badRequest(`${local} does not exist in ${zone} (the clocks move forward then). Pick another time.`);
  return new Date(utc);
}

/** The club time of an instant, as 2026-12-20 09:30. */
export function inZone(d: Date, zone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** Parses what a person typed. Throws 400 when it is not a time, is too soon or is too far away. */
export function parseWhen(raw: unknown, zone: string, at: Date = now()): Date {
  if (typeof raw !== 'string' || !raw.trim()) throw badRequest('scheduled_at is required', 'SCHEDULED_AT_REQUIRED');
  const s = raw.trim();
  const d = WITH_ZONE.test(s) ? new Date(s) : zonedToUtc(s, zone);
  if (Number.isNaN(d.getTime())) throw badRequest('scheduled_at is not a time');
  const lead = (d.getTime() - at.getTime()) / 60_000;
  if (lead < MIN_LEAD_MIN) throw badRequest(`scheduled_at must be at least ${MIN_LEAD_MIN} minutes from now (${inZone(at, zone)} ${zone} now)`, 'SCHEDULE_TOO_SOON');
  if (lead > MAX_AHEAD_DAYS * 24 * 60) throw badRequest(`scheduled_at is more than ${MAX_AHEAD_DAYS} days away`, 'SCHEDULE_TOO_FAR');
  return d;
}
