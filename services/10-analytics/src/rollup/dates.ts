// Calendar-day helpers. Days are 'YYYY-MM-DD' strings in the account's day (America/Denver unless the platform says otherwise).
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const isDay = (s: unknown): s is string => typeof s === 'string' && DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Monday of the week that holds the day. */
export function weekStart(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(day, -((dow + 6) % 7));
}

export const todayDenver = (now = new Date()): string => now.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });

/** The period of equal length that ends the day before `from`. */
export function previousRange(from: string, to: string): { from: string; to: string } {
  const n = daysBetween(from, to) + 1;
  return { from: addDays(from, -n), to: addDays(from, -1) };
}

/** The same calendar date one year earlier. 29 February becomes 28 February. */
export function yearAgo(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate(); // days in that month last year
  return `${String(y - 1).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** The same days one year earlier: starts on the same date a year back and has the same number of days. */
export function yoyRange(from: string, to: string): { from: string; to: string } {
  const start = yearAgo(from);
  return { from: start, to: addDays(start, daysBetween(from, to)) };
}
