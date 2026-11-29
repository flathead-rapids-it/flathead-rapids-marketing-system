// Turning the camera's clock reading into a real moment in time.
//
// EXIF stores "2026:11:29 10:15:03" with no time zone. Newer phones add
// OffsetTimeOriginal ("-07:00"). Without it we assume the club's home time zone,
// because nearly every photo is taken at a Flathead Rapids game or practice.

export const HOME_TIME_ZONE = 'America/Denver';

const EXIF_DATE = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/;
const OFFSET = /^([+-])(\d{2}):?(\d{2})$/;

/** Minutes the zone is ahead of UTC at that moment (Denver: -360 in summer, -420 in winter). */
function zoneOffsetMinutes(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - utcMs) / 60000);
}

/** A wall-clock time in a zone, as a Date. Handles summer time. */
export function wallClockToDate(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  s: number,
  timeZone: string
): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  // Two passes settle the offset even right next to a summer-time switch.
  let utc = guess - zoneOffsetMinutes(guess, timeZone) * 60000;
  utc = guess - zoneOffsetMinutes(utc, timeZone) * 60000;
  return new Date(utc);
}

/**
 * Parses an EXIF date. Uses the offset when the file has one, else the home zone.
 * Returns null for blank or impossible values (cameras write "0000:00:00 00:00:00").
 */
export function parseExifDate(raw: unknown, offset?: unknown, timeZone = HOME_TIME_ZONE): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  const m = typeof raw === 'string' ? EXIF_DATE.exec(raw.trim()) : null;
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  if (y < 1990 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;

  const off = typeof offset === 'string' ? OFFSET.exec(offset.trim()) : null;
  const date = off
    ? new Date(Date.UTC(y, mo - 1, d, h, mi, s) - (off[1] === '-' ? -1 : 1) * (Number(off[2]) * 60 + Number(off[3])) * 60000)
    : wallClockToDate(y, mo, d, h, mi, s, timeZone);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Dates far in the future or before digital cameras mean the camera clock was wrong. */
export function plausible(date: Date | null, now = Date.now()): Date | null {
  if (!date) return null;
  const t = date.getTime();
  return t > Date.UTC(1990, 0, 1) && t < now + 24 * 3600 * 1000 ? date : null;
}
